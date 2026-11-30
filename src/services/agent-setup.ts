import { spawn } from "node:child_process";
import { constants as fsConstants } from "node:fs";
import { access, mkdtemp, realpath, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { randomUUID } from "node:crypto";
import {
  applySkillInstallationPlan,
  planBundledSkillInstallation,
  SkillConflictError,
  type SkillInstallation,
  type SkillInstallationPlan,
} from "./skill-installer.js";
import {
  planManagedGuidance,
  type GuidanceStatus,
  type ManagedGuidancePlan,
} from "./managed-guidance.js";
import {
  applyManagedFilePlan,
  createManagedFileApplyContext,
  ManagedFileApplyError,
  ManagedFileRollbackError,
  revalidateManagedFilePlan,
  verifyManagedFilePostimage,
  type ManagedFileApplyContext,
  type ManagedFileApplyHooks,
  type ManagedFilePlan,
} from "./managed-file.js";
import { type AgentDetection, type AgentId } from "./setup-wizard.js";
import {
  AGENT_IDS,
  classifyAgentVersion,
  getAgentTarget,
  MCP_SERVER_NAME,
  runAgentCommand,
  type AgentCommand,
  type AgentMcpScope,
  type AgentTargetMcpContext,
  type AgentTargetRuntime,
  type AgentTargetDefinition,
} from "./agent-targets.js";
import {
  applyOpenCodeConfigPlan,
  classifyOpenCodeAstRegistration,
  planOpenCodeConfig,
  resolveOpenCodeConfigPath,
  OpenCodeConfigRecoveryError,
  runOpenCodeConfigTransaction,
  withIsolatedOpenCodeConfig,
  type OpenCodeConfigPlan,
} from "./opencode-config.js";

export type { AgentDetection } from "./setup-wizard.js";

const DEFAULT_COMMAND_TIMEOUT_MS = 120_000;
const MAX_COMMAND_OUTPUT_BYTES = 1024 * 1024;
/** Detection runs it on every requested agent before setup. */
export const VERSION_COMMAND: AgentCommand = { args: ["--version"] };
/** OpenCode runs both against an isolated copy of its configuration. */
export const OPENCODE_RESOLVED_CONFIG_COMMAND: AgentCommand = {
  args: ["debug", "config", "--pure"],
};
const OPENCODE_MCP_LIST_COMMAND: AgentCommand = { args: ["mcp", "list", "--pure"] };
/** Stands for the empty directory setup creates for Claude Code at user scope. */
export const TEMPORARY_DIRECTORY_PLACEHOLDER = "<temporary directory>";

interface CommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface McpInspection {
  agent: AgentId;
  status: "missing" | "current" | "repairable" | "conflict" | "blocked_untrusted_folder";
  detail?: string;
  /** Set when the entry belongs to this higher-precedence scope, not the requested one. */
  shadowedBy?: AgentMcpScope;
}

export interface DetectInstalledAgentsOptions {
  environment?: NodeJS.ProcessEnv;
  commandTimeoutMs?: number;
  /** Limits detection to these agents; every agent is probed when omitted. */
  agents?: readonly AgentId[];
}

export interface RunAgentSetupOptions {
  agents: readonly AgentId[];
  detections: readonly AgentDetection[];
  sourceSkillPath: string;
  sourceGuidancePath: string;
  releaseManifestPath: string;
  serverEntryPath: string;
  environment?: NodeJS.ProcessEnv;
  nodeExecutable?: string;
  forceSkill?: boolean;
  /** Leaves the bundled skill out: setup does not plan, inspect, write or report it. */
  skipSkill?: boolean;
  /** Leaves the managed guidance out: setup does not read, write or report it. */
  skipGuidance?: boolean;
  /**
   * Where Claude Code registers the server and installs the skill; user when omitted. The local
   * and project scopes accept only Claude Code, require skipGuidance, and run Claude from
   * projectRoot.
   */
  scope?: AgentMcpScope;
  /** Absolute project root for the local and project scopes. */
  projectRoot?: string;
  commandTimeoutMs?: number;
}

export interface AgentSetupItem {
  agent: AgentId;
  executable: string;
  version?: string;
  mcp: "configured" | "unchanged";
  /** Absent when setup ran without the bundled skill. */
  skill?: SkillInstallation["status"];
  /** Absent when setup ran without the managed guidance. */
  guidance?: GuidanceStatus;
}

export interface AgentSetupResult {
  version: 2;
  status: "ok";
  command: "setup";
  server: {
    name: typeof MCP_SERVER_NAME;
    command: string;
    args: [string];
  };
  agents: AgentSetupItem[];
  /** Present only when setup ran at the local or project scope. */
  scope?: Exclude<AgentMcpScope, "user">;
  correlation_id: string;
  physical_writes: Array<{
    path: string;
    asset: "skill" | "guidance" | "mcp_config";
    status: string;
  }>;
}

/** One agent command a dry run plans; the agent's executable runs it from the agent's cwd. */
export interface PlannedAgentCommand {
  args: string[];
  stdin?: string;
  /** Runs only when the results of the inspection commands before it allow it. */
  conditional?: true;
  /** Runs against a temporary copy of the OpenCode configuration. */
  isolated_config?: true;
}

/** What setup does after the inspection reports a status. */
export type PlannedMcpBranch =
  | {
      /** Files written before the commands run. */
      writes?: string[];
      commands: PlannedAgentCommand[];
      /** Runs instead of the rest of the repair when removing or registering fails. */
      recovery?: { commands: PlannedAgentCommand[] };
    }
  | { stop: string };

export interface AgentSetupPlanItem {
  agent: AgentId;
  executable: string;
  version_check: PlannedAgentCommand & { cwd: string };
  /** Where the MCP commands run. */
  cwd: string;
  inspect: PlannedAgentCommand[];
  branches: Partial<Record<McpInspection["status"], PlannedMcpBranch>>;
}

/** The dry-run result: exact file plans and a conditional MCP plan per agent. */
export interface AgentSetupPlan {
  version: 2;
  status: "ok";
  command: "setup";
  dry_run: true;
  server: AgentSetupResult["server"];
  scope?: AgentSetupResult["scope"];
  /** Every file setup would manage; `unchanged` files are not written. */
  files: Array<
    AgentSetupResult["physical_writes"][number] & {
      /** Written only on the agent's missing or repairable branch. */
      conditional?: true;
    }
  >;
  agents: AgentSetupPlanItem[];
}

export class AgentSetupError extends Error {
  readonly code: string;
  readonly details?: unknown;

  constructor(message: string, code: string, details?: unknown) {
    super(message);
    this.name = "AgentSetupError";
    this.code = code;
    this.details = details;
  }
}

export async function applyManagedAssetPlans(
  skillPlan: SkillInstallationPlan,
  guidancePlan: ManagedGuidancePlan,
  context: ManagedFileApplyContext = createManagedFileApplyContext(),
  hooks: ManagedFileApplyHooks = {},
): Promise<AgentSetupResult["physical_writes"]> {
  const physicalWrites: AgentSetupResult["physical_writes"] = [];
  const possiblyCommitted: AgentSetupResult["physical_writes"] = [];
  const rolledBack: AgentSetupResult["physical_writes"] = [];
  const rollbackFailed: AgentSetupResult["physical_writes"] = [];
  const authenticated: ManagedFilePlan[] = [];
  let activePlan: { file: ManagedFilePlan; asset: "skill" | "guidance" } | undefined;
  let skillBundleApplying = true;
  try {
    for (const file of [...skillPlan.files, ...guidancePlan.files]) {
      await revalidateManagedFilePlan(file);
    }
    await applySkillInstallationPlan(
      skillPlan,
      (file) => {
        authenticated.push(file);
        if (file.status !== "unchanged")
          physicalWrites.push({ path: file.path, asset: "skill", status: file.status });
      },
      context,
      hooks,
    );
    skillBundleApplying = false;
    const plans = guidancePlan.files.map((file) => ({ file, asset: "guidance" as const }));
    for (const { file, asset } of plans) {
      activePlan = { file, asset };
      for (const current of authenticated) {
        await verifyManagedFilePostimage(current, context);
      }
      await applyManagedFilePlan(file, context, hooks);
      authenticated.push(file);
      if (file.status !== "unchanged") {
        physicalWrites.push({ path: file.path, asset, status: file.status });
      }
      activePlan = undefined;
    }
    for (const current of authenticated) {
      await verifyManagedFilePostimage(current, context);
    }
    return physicalWrites;
  } catch (error) {
    if (skillBundleApplying) physicalWrites.length = 0;
    if (activePlan !== undefined && activePlan.file.status !== "unchanged") {
      const write = {
        path: activePlan.file.path,
        asset: activePlan.asset,
        status: activePlan.file.status,
      };
      if (error instanceof ManagedFileRollbackError) {
        rolledBack.push(write);
      } else if (error instanceof ManagedFileApplyError) {
        if (error.commitState === "committed") {
          physicalWrites.push(write);
        } else {
          possiblyCommitted.push(write);
        }
        if (error.rollbackState === "failed") {
          rollbackFailed.push(write);
        }
      }
    }
    throw new AgentSetupError(
      error instanceof Error ? error.message : "Managed asset apply failed.",
      "AGENT_ASSET_APPLY_FAILED",
      {
        completed_writes: physicalWrites,
        possibly_committed: possiblyCommitted,
        rolled_back: rolledBack,
        rollback_failed: rollbackFailed,
        pending: [
          ...skillPlan.files
            .filter((file) => file.status !== "unchanged")
            .map((file) => ({ path: file.path, asset: "skill", status: file.status })),
          ...guidancePlan.files
            .filter((file) => file.status !== "unchanged")
            .map((file) => ({ path: file.path, asset: "guidance", status: file.status })),
        ].filter(
          (pending) =>
            !physicalWrites.some(
              (completed) => completed.path === pending.path && completed.asset === pending.asset,
            ) &&
            !possiblyCommitted.some(
              (uncertain) => uncertain.path === pending.path && uncertain.asset === pending.asset,
            ),
        ),
      },
    );
  }
}

async function verifyManagedAssetPlans(
  skillPlan: SkillInstallationPlan,
  guidancePlan: ManagedGuidancePlan,
  context: ManagedFileApplyContext,
): Promise<void> {
  try {
    for (const file of [...skillPlan.files, ...guidancePlan.files]) {
      await verifyManagedFilePostimage(file, context);
    }
  } catch (error) {
    throw new AgentSetupError(
      error instanceof Error ? error.message : "Managed asset postimage verification failed.",
      "AGENT_ASSET_APPLY_FAILED",
      { cause: error instanceof Error ? error.message : String(error) },
    );
  }
}

function environmentPath(environment: NodeJS.ProcessEnv): string {
  return environment.PATH ?? environment.Path ?? environment.path ?? "";
}

async function isExecutableFile(candidate: string): Promise<boolean> {
  try {
    const candidateStat = await stat(candidate);
    if (!candidateStat.isFile()) {
      return false;
    }
    if (process.platform !== "win32") {
      await access(candidate, fsConstants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
}

async function findExecutable(
  command: string,
  environment: NodeJS.ProcessEnv,
): Promise<string | undefined> {
  const extensions =
    process.platform === "win32"
      ? (environment.PATHEXT ?? ".EXE;.CMD;.BAT;.COM").split(";").filter(Boolean)
      : [""];

  for (const directory of environmentPath(environment).split(path.delimiter)) {
    if (directory === "") {
      continue;
    }
    for (const extension of extensions) {
      const candidate = path.resolve(directory, `${command}${extension}`);
      if (await isExecutableFile(candidate)) {
        return realpath(candidate);
      }
    }
  }
  return undefined;
}

async function runCommand(
  executable: string,
  args: string[],
  options: {
    environment: NodeJS.ProcessEnv;
    timeoutMs: number;
    input?: string;
    workingDirectory?: string;
  },
): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, {
      cwd: options.workingDirectory,
      env: options.environment,
      shell: false,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    let outputBytes = 0;
    let settled = false;

    const finishWithError = (error: Error): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timeout);
      child.kill("SIGKILL");
      reject(error);
    };
    const appendOutput = (target: "stdout" | "stderr", chunk: Buffer): void => {
      outputBytes += chunk.byteLength;
      if (outputBytes > MAX_COMMAND_OUTPUT_BYTES) {
        finishWithError(
          new AgentSetupError(
            `Agent command exceeded ${MAX_COMMAND_OUTPUT_BYTES} output bytes.`,
            "AGENT_COMMAND_OUTPUT_LIMIT",
          ),
        );
        return;
      }
      if (target === "stdout") {
        stdout += chunk.toString("utf8");
      } else {
        stderr += chunk.toString("utf8");
      }
    };

    const timeout = setTimeout(() => {
      finishWithError(
        new AgentSetupError(
          `Agent command timed out after ${options.timeoutMs}ms.`,
          "AGENT_COMMAND_TIMEOUT",
        ),
      );
    }, options.timeoutMs);

    child.stdout.on("data", (chunk: Buffer) => appendOutput("stdout", chunk));
    child.stderr.on("data", (chunk: Buffer) => appendOutput("stderr", chunk));
    child.on("error", () => {
      finishWithError(
        new AgentSetupError("Failed to start the agent command.", "AGENT_COMMAND_START"),
      );
    });
    child.on("close", (exitCode) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timeout);
      resolve({ exitCode: exitCode ?? 1, stdout, stderr });
    });

    child.stdin.end(options.input);
  });
}

export function commandFailure(
  agent: AgentId,
  operation: string,
  result: CommandResult,
): AgentSetupError {
  return new AgentSetupError(
    `${getAgentTarget(agent).label} ${operation} failed with exit code ${result.exitCode}.`,
    "AGENT_COMMAND_FAILED",
    { agent, operation, reason: `Command exited with code ${result.exitCode}.` },
  );
}

export function targetRuntime(
  detection: AgentDetection,
  environment: NodeJS.ProcessEnv,
  timeoutMs: number,
  workingDirectory?: string,
): AgentTargetRuntime {
  return {
    run: (args, input) =>
      runCommand(detection.executable!, [...args], {
        environment,
        timeoutMs,
        input,
        workingDirectory,
      }),
  };
}

export async function inspectMcp(
  agent: AgentId,
  detection: AgentDetection,
  context: AgentTargetMcpContext,
  environment: NodeJS.ProcessEnv,
  timeoutMs: number,
  workingDirectory: string | undefined,
): Promise<McpInspection> {
  const target = getAgentTarget(agent);
  const inspection = await target.mcp.inspect(
    targetRuntime(detection, environment, timeoutMs, workingDirectory),
    context,
  );
  if (inspection.status === "error") {
    throw commandFailure(agent, inspection.operation, inspection.result);
  }
  return {
    agent,
    status: inspection.status,
    ...(inspection.detail ? { detail: inspection.detail } : {}),
    ...("shadowedBy" in inspection && inspection.shadowedBy
      ? { shadowedBy: inspection.shadowedBy }
      : {}),
  };
}

async function verifyOpenCode(
  detection: AgentDetection,
  environment: NodeJS.ProcessEnv,
  timeoutMs: number,
  context: { nodeExecutable: string; serverEntryPath: string },
): Promise<void> {
  await withIsolatedOpenCodeConfig(
    environment,
    environment.HOME ?? os.homedir(),
    async (isolatedEnvironment) => {
      const runtime = targetRuntime(detection, isolatedEnvironment, timeoutMs);
      const resolved = await runAgentCommand(runtime, OPENCODE_RESOLVED_CONFIG_COMMAND);
      if (resolved.exitCode !== 0)
        throw commandFailure("opencode", "resolved configuration verification", resolved);
      let config: any;
      try {
        config = JSON.parse(resolved.stdout);
      } catch {
        throw new AgentSetupError(
          "OpenCode resolved configuration output is unknown.",
          "AGENT_VERIFICATION_FAILED",
          { agent: "opencode" },
        );
      }
      const command = config?.mcp?.ast?.command;
      const guard = config?.mcp?.ast?.environment?.AST_MCP_APPLY_GUARD;
      if (
        !Array.isArray(command) ||
        command.length !== 2 ||
        command[0] !== context.nodeExecutable ||
        command[1] !== context.serverEntryPath ||
        guard !== "allow"
      ) {
        throw new AgentSetupError(
          "OpenCode resolved configuration does not contain the expected ast server.",
          "AGENT_VERIFICATION_FAILED",
          { agent: "opencode" },
        );
      }
      const listed = await runAgentCommand(runtime, OPENCODE_MCP_LIST_COMMAND);
      const plainList = listed.stdout.replaceAll("\u001b", "");
      if (listed.exitCode !== 0 || !/ast[\s\S]*connected/i.test(plainList)) {
        throw new AgentSetupError(
          "OpenCode did not report the ast server as connected.",
          "AGENT_VERIFICATION_FAILED",
          { agent: "opencode" },
        );
      }
    },
  );
}

async function configureMcp(
  agent: AgentId,
  detection: AgentDetection,
  context: AgentTargetMcpContext,
  environment: NodeJS.ProcessEnv,
  timeoutMs: number,
  workingDirectory: string | undefined,
): Promise<void> {
  const target = getAgentTarget(agent);
  const added = await target.mcp.register(
    targetRuntime(detection, environment, timeoutMs, workingDirectory),
    context,
  );
  if (!target.mcp.registrationAccepted(added)) {
    throw commandFailure(agent, "MCP registration", added);
  }
  const verified = await inspectMcp(
    agent,
    detection,
    context,
    environment,
    timeoutMs,
    workingDirectory,
  );
  if (verified.status !== "current") {
    throw new AgentSetupError(
      `${target.label} saved the MCP registration but verification did not match.`,
      "AGENT_VERIFICATION_FAILED",
      { agent, inspection: verified },
    );
  }
}

async function repairMcp(
  agent: AgentId,
  detection: AgentDetection,
  context: AgentTargetMcpContext,
  environment: NodeJS.ProcessEnv,
  timeoutMs: number,
  workingDirectory: string | undefined,
): Promise<void> {
  const target = getAgentTarget(agent);
  const runtime = targetRuntime(detection, environment, timeoutMs, workingDirectory);
  const authenticated = await target.mcp.inspect(runtime, context);
  if (authenticated.status !== "repairable") {
    throw new AgentSetupError(
      `${target.label} legacy registration changed before repair and was not removed.`,
      "AGENT_MCP_CONFLICT",
      { agent, inspection: authenticated },
    );
  }

  const recover = async (cause: unknown): Promise<void> => {
    const durable = await target.mcp.inspect(runtime, context);
    if (durable.status === "current") return;
    if (durable.status === "repairable") throw cause;
    if (durable.status !== "missing") {
      throw new AgentSetupError(
        `${target.label} migration outcome conflicts with the authenticated registration; it was preserved.`,
        "AGENT_MCP_CONFLICT",
        { agent, inspection: durable },
      );
    }

    // The authenticated preimage is absent. Add it directly: never unregister
    // here, because a concurrent replacement must make this add fail harmlessly.
    const restored = await target.mcp.registerLegacy(runtime, context);
    const afterRestore = await target.mcp.inspect(runtime, context);
    if (afterRestore.status === "current") return;
    if (afterRestore.status === "repairable") throw cause;
    if (!target.mcp.registrationAccepted(restored) && afterRestore.status === "conflict") {
      throw new AgentSetupError(
        `${target.label} changed concurrently during migration recovery; the replacement was preserved.`,
        "AGENT_MCP_CONFLICT",
        { agent, inspection: afterRestore },
      );
    }
    throw new AgentSetupError(
      `${target.label} migration failed and its authenticated legacy registration is missing.`,
      "AGENT_VERIFICATION_FAILED",
      { agent, cause: cause instanceof Error ? cause.message : String(cause), afterRestore },
    );
  };

  try {
    let removalError: unknown;
    try {
      const removed = await target.mcp.unregister(runtime, context);
      if (!target.mcp.removalAccepted(removed)) {
        removalError = commandFailure(agent, "legacy MCP removal", removed);
      }
    } catch (error) {
      removalError = error;
    }
    if (removalError !== undefined) {
      return recover(removalError);
    }

    const added = await target.mcp.register(runtime, context);
    if (!target.mcp.registrationAccepted(added)) {
      throw commandFailure(agent, "MCP registration repair", added);
    }
    const verified = await target.mcp.inspect(runtime, context);
    if (verified.status !== "current") {
      throw new AgentSetupError(
        `${target.label} saved the repaired MCP registration but verification did not match.`,
        "AGENT_VERIFICATION_FAILED",
        { agent, inspection: verified },
      );
    }
  } catch (error) {
    return recover(error);
  }
}

async function assertRegularFile(filePath: string, label: string): Promise<void> {
  let fileStat;
  try {
    fileStat = await stat(filePath);
  } catch (error) {
    throw new AgentSetupError(`${label} does not exist: ${filePath}`, "SETUP_ARTIFACT_MISSING", {
      cause: error instanceof Error ? error.message : String(error),
    });
  }
  if (!fileStat.isFile()) {
    throw new AgentSetupError(
      `${label} is not a regular file: ${filePath}`,
      "SETUP_ARTIFACT_INVALID",
    );
  }
}

export async function resolveServerEntryPath(cliExecutablePath: string): Promise<string> {
  const resolvedCli = await realpath(cliExecutablePath);
  return path.join(path.dirname(resolvedCli), "index.js");
}

function requestedDetections(options: DetectInstalledAgentsOptions): readonly AgentId[] {
  const requested = options.agents;
  return requested === undefined ? AGENT_IDS : AGENT_IDS.filter((id) => requested.includes(id));
}

/** Resolves an agent from PATH without running it; installed agents carry no compatibility. */
async function locateAgent(id: AgentId, environment: NodeJS.ProcessEnv): Promise<AgentDetection> {
  const definition = getAgentTarget(id);
  const executable = await findExecutable(definition.command, environment);
  if (executable === undefined) {
    return {
      id,
      label: definition.label,
      installed: false,
      compatibility: { status: "unavailable", reason: "Not found in PATH." },
    };
  }
  return { id, label: definition.label, installed: true, executable };
}

/**
 * Finds the requested agents on PATH and stops there: unlike detectInstalledAgents it never runs
 * the version command, so an agent missing from PATH is reported exactly as detection reports it.
 */
export async function locateInstalledAgents(
  options: Omit<DetectInstalledAgentsOptions, "commandTimeoutMs"> = {},
): Promise<AgentDetection[]> {
  const environment = options.environment ?? process.env;
  return Promise.all(requestedDetections(options).map((id) => locateAgent(id, environment)));
}

export async function detectInstalledAgents(
  options: DetectInstalledAgentsOptions = {},
): Promise<AgentDetection[]> {
  const environment = options.environment ?? process.env;
  const timeoutMs = options.commandTimeoutMs ?? 5000;

  // Probing runs each client, and some clients write to HOME when they start.
  return Promise.all(
    requestedDetections(options).map(async (id): Promise<AgentDetection> => {
      const located = await locateAgent(id, environment);
      const { label, executable } = located;
      if (executable === undefined) return located;

      let version: string | undefined;
      try {
        const result = await runCommand(executable, [...VERSION_COMMAND.args], {
          environment,
          timeoutMs,
        });
        version = `${result.stdout}\n${result.stderr}`
          .split(/\r?\n/)
          .map((line) => line.trim())
          .find(Boolean);
      } catch {
        version = undefined;
      }
      const compatibility =
        version === undefined
          ? {
              status: "incompatible" as const,
              reason: "Version command did not produce admitted evidence.",
            }
          : classifyAgentVersion(id, version);
      return { id, label, installed: true, executable, version, compatibility };
    }),
  );
}

export async function runAgentSetup(options: RunAgentSetupOptions): Promise<AgentSetupResult> {
  return withNeutralDirectory((neutralDirectory) => runAgentSetupFrom(options, neutralDirectory));
}

/**
 * Runs the operation with a new empty directory and removes it afterwards. A client that
 * resolves MCP entries from its working directory reports the entry of that directory and hides
 * the user-scoped one. An empty directory has no entry of its own.
 */
export async function withNeutralDirectory<T>(
  operation: (neutralDirectory: string) => Promise<T>,
): Promise<T> {
  const neutralDirectory = await mkdtemp(path.join(os.tmpdir(), "ast-setup-"));
  try {
    return await operation(neutralDirectory);
  } finally {
    await rm(neutralDirectory, { recursive: true, force: true });
  }
}

/** What the real setup and its dry run both derive from the options before any agent command. */
export interface AgentSetupContext {
  options: RunAgentSetupOptions;
  requested: AgentId[];
  projectScope: boolean;
  correlationId: string;
  environment: NodeJS.ProcessEnv;
  nodeExecutable: string;
  timeoutMs: number;
  mcpContext: AgentTargetMcpContext;
  detectionMap: Map<AgentId, AgentDetection>;
}

export function workingDirectoryFor(
  context: AgentSetupContext,
  agent: AgentId,
  neutralDirectory: string,
): string | undefined {
  const target: AgentTargetDefinition = getAgentTarget(agent);
  if (!target.scopeFollowsWorkingDirectory) return undefined;
  // At a project scope the entry belongs to the project root, so Claude runs from there.
  return context.projectScope ? context.options.projectRoot : neutralDirectory;
}

/** Validates the request and the detected agents; reads files but runs no agent command. */
export async function prepareAgentSetup(options: RunAgentSetupOptions): Promise<AgentSetupContext> {
  const projectScope = options.scope !== undefined && options.scope !== "user";
  const correlationId = randomUUID();
  const environment = options.environment ?? process.env;
  const nodeExecutable = options.nodeExecutable ?? process.execPath;
  const timeoutMs = options.commandTimeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS;
  const requested = AGENT_IDS.filter((agent) => options.agents.includes(agent));
  if (requested.length === 0) {
    throw new AgentSetupError("At least one agent must be selected.", "SETUP_NO_AGENTS");
  }
  if (projectScope) {
    if (requested.length !== 1 || requested[0] !== "claude") {
      throw new AgentSetupError(
        `The ${options.scope} scope is supported only for Claude Code.`,
        "SETUP_SCOPE_UNSUPPORTED",
        { scope: options.scope },
      );
    }
    if (!options.skipGuidance) {
      throw new AgentSetupError(
        `The ${options.scope} scope has no project destination for the managed guidance; skip it.`,
        "SETUP_SCOPE_UNSUPPORTED",
        { scope: options.scope },
      );
    }
    if (options.projectRoot === undefined || !path.isAbsolute(options.projectRoot)) {
      throw new AgentSetupError(
        `The ${options.scope} scope requires an absolute project root.`,
        "SETUP_SCOPE_UNSUPPORTED",
        { scope: options.scope },
      );
    }
  }
  const mcpContext: AgentTargetMcpContext = {
    serverEntryPath: options.serverEntryPath,
    nodeExecutable,
    ...(projectScope ? { scope: options.scope } : {}),
  };

  const detectionMap = new Map(options.detections.map((item) => [item.id, item]));
  for (const agent of requested) {
    const detection = detectionMap.get(agent);
    if (!detection?.installed || detection.executable === undefined) {
      throw new AgentSetupError(
        `${getAgentTarget(agent).label} is not installed or is not available in PATH.`,
        "AGENT_NOT_INSTALLED",
        { agent },
      );
    }
    if (detection.compatibility && detection.compatibility.status !== "compatible") {
      throw new AgentSetupError(
        `${getAgentTarget(agent).label} is incompatible: ${detection.compatibility.reason}`,
        detection.compatibility.status === "blocked_untrusted_folder"
          ? "AGENT_TRUST_REQUIRED"
          : "AGENT_INCOMPATIBLE",
        { agent, correlation_id: correlationId },
      );
    }
  }
  await assertRegularFile(options.serverEntryPath, "MCP server entrypoint");
  if (!options.skipSkill) await assertRegularFile(options.sourceSkillPath, "Bundled skill");
  return {
    options,
    requested,
    projectScope,
    correlationId,
    environment,
    nodeExecutable,
    timeoutMs,
    mcpContext,
    detectionMap,
  };
}

/** Plans the OpenCode configuration file from its current content; runs no agent command. */
async function planOpenCodeFile(context: AgentSetupContext): Promise<OpenCodeConfigPlan> {
  const { environment } = context;
  return planOpenCodeConfig({
    filePath: resolveOpenCodeConfigPath(environment, environment.HOME ?? os.homedir()),
    nodeExecutable: context.nodeExecutable,
    serverEntryPath: context.options.serverEntryPath,
  }).catch((error: unknown) => {
    throw new AgentSetupError(
      error instanceof Error ? error.message : "OpenCode configuration preflight failed.",
      "AGENT_MCP_CONFLICT",
      { agent: "opencode", correlation_id: context.correlationId },
    );
  });
}

/** Where the skill goes for this request; uninstall plans its removal from the same options. */
export function skillPlanOptions(
  context: AgentSetupContext,
): Omit<Parameters<typeof planBundledSkillInstallation>[0], "force"> {
  const { options, requested, projectScope, environment } = context;
  return {
    target: requested,
    ...(projectScope ? { scope: "project", projectRoot: options.projectRoot } : { scope: "user" }),
    sourceSkillPath: options.sourceSkillPath,
    releaseManifestPath: options.releaseManifestPath,
    environment,
    homeDirectory: environment.HOME ?? os.homedir(),
  };
}

/** Where the guidance goes for this request; uninstall plans its removal from the same options. */
export function guidancePlanOptions(
  context: AgentSetupContext,
): Parameters<typeof planManagedGuidance>[0] {
  const { options, requested, environment } = context;
  return {
    agents: requested,
    sourceGuidancePath: options.sourceGuidancePath,
    environment,
    homeDirectory: environment.HOME ?? os.homedir(),
  };
}

/** Plans the skill and the guidance from the files they would touch; writes nothing. */
async function planManagedAssets(
  context: AgentSetupContext,
): Promise<{ skillPlan: SkillInstallationPlan; guidancePlan: ManagedGuidancePlan }> {
  const { options, correlationId } = context;
  // A skipped asset gets an empty plan, so nothing below inspects, writes or reports it.
  let skillPlan: SkillInstallationPlan = { installations: [], files: [] };
  try {
    if (!options.skipSkill)
      skillPlan = await planBundledSkillInstallation({
        ...skillPlanOptions(context),
        force: options.forceSkill ?? false,
      });
  } catch (error) {
    if (error instanceof SkillConflictError) {
      throw new AgentSetupError(
        `Skill already exists with different content at ${error.destination}; pass --force-skill to replace it.`,
        "AGENT_SKILL_CONFLICT",
        { path: error.destination },
      );
    }
    throw new AgentSetupError(
      error instanceof Error ? error.message : "Skill preflight failed.",
      "SETUP_ASSET_INVALID",
      { asset: "skill", correlation_id: correlationId },
    );
  }

  let guidancePlan: ManagedGuidancePlan = { installations: [], files: [] };
  try {
    if (!options.skipGuidance)
      guidancePlan = await planManagedGuidance(guidancePlanOptions(context));
  } catch (error) {
    throw new AgentSetupError(
      error instanceof Error ? error.message : "Managed guidance preflight failed.",
      "AGENT_GUIDANCE_CONFLICT",
      { asset: "guidance", correlation_id: correlationId },
    );
  }

  return { skillPlan, guidancePlan };
}

async function runAgentSetupFrom(
  options: RunAgentSetupOptions,
  neutralDirectory: string,
): Promise<AgentSetupResult> {
  const context = await prepareAgentSetup(options);
  const {
    requested,
    projectScope,
    correlationId,
    environment,
    nodeExecutable,
    timeoutMs,
    mcpContext,
    detectionMap,
  } = context;

  let openCodePlan: OpenCodeConfigPlan | undefined;
  if (requested.includes("opencode")) {
    openCodePlan = await planOpenCodeFile(context);
    const effective = await withIsolatedOpenCodeConfig(
      environment,
      environment.HOME ?? os.homedir(),
      (isolatedEnvironment) =>
        runAgentCommand(
          targetRuntime(detectionMap.get("opencode")!, isolatedEnvironment, timeoutMs),
          OPENCODE_RESOLVED_CONFIG_COMMAND,
        ),
    );
    if (effective.exitCode !== 0) {
      throw new AgentSetupError(
        `OpenCode effective configuration preflight failed with exit code ${effective.exitCode}.`,
        "AGENT_MCP_CONFLICT",
        { agent: "opencode", correlation_id: correlationId },
      );
    }
    let effectiveConfig: any;
    try {
      effectiveConfig = JSON.parse(effective.stdout);
    } catch {
      throw new AgentSetupError(
        "OpenCode effective configuration output is unknown.",
        "AGENT_MCP_CONFLICT",
        { agent: "opencode", correlation_id: correlationId },
      );
    }
    const effectiveAstStatus = classifyOpenCodeAstRegistration(
      effectiveConfig?.mcp?.ast,
      nodeExecutable,
      options.serverEntryPath,
    );
    if (effectiveAstStatus === "conflict") {
      throw new AgentSetupError(
        "OpenCode effective configuration conflict at mcp.ast.",
        "AGENT_MCP_CONFLICT",
        { agent: "opencode", correlation_id: correlationId },
      );
    }
    if (effectiveAstStatus === "current" && openCodePlan.status === "installed") {
      openCodePlan = { ...openCodePlan, status: "unchanged" };
    }
  }

  const inspections = await Promise.all(
    requested.map((agent) =>
      agent === "opencode"
        ? Promise.resolve<McpInspection>({
            agent,
            status: openCodePlan?.status === "unchanged" ? "current" : "missing",
          })
        : inspectMcp(
            agent,
            detectionMap.get(agent)!,
            mcpContext,
            environment,
            timeoutMs,
            workingDirectoryFor(context, agent, neutralDirectory),
          ),
    ),
  );
  const conflict = inspections.find((item) => item.status === "conflict");
  if (conflict !== undefined) {
    throw new AgentSetupError(
      `Conflicting ${getAgentTarget(conflict.agent).label} MCP registration: ${conflict.detail}`,
      "AGENT_MCP_CONFLICT",
      { agent: conflict.agent },
    );
  }
  const blocked = inspections.find((item) => item.status === "blocked_untrusted_folder");
  if (blocked !== undefined) {
    throw new AgentSetupError(
      `${getAgentTarget(blocked.agent).label} requires the working folder to be trusted before setup.`,
      "AGENT_TRUST_REQUIRED",
      { agent: blocked.agent, correlation_id: correlationId },
    );
  }

  const { skillPlan, guidancePlan } = await planManagedAssets(context);

  const skillStatuses = new Map(
    skillPlan.installations.map((installation) => [installation.target, installation.status]),
  );
  const guidanceStatuses = new Map(
    guidancePlan.installations.map((installation) => [installation.agent, installation.status]),
  );
  const applyContext = createManagedFileApplyContext();
  const physicalWrites = await applyManagedAssetPlans(skillPlan, guidancePlan, applyContext);

  const completed: AgentSetupItem[] = [];
  for (const agent of requested) {
    const detection = detectionMap.get(agent)!;
    const inspection = inspections.find((item) => item.agent === agent)!;
    try {
      await verifyManagedAssetPlans(skillPlan, guidancePlan, applyContext);
      if (inspection.status === "missing" || inspection.status === "repairable") {
        if (agent === "opencode") {
          try {
            await runOpenCodeConfigTransaction(openCodePlan!, async () => {
              await applyOpenCodeConfigPlan(openCodePlan!);
              await verifyOpenCode(detection, environment, timeoutMs, {
                nodeExecutable,
                serverEntryPath: options.serverEntryPath,
              });
            });
          } catch (error) {
            if (error instanceof OpenCodeConfigRecoveryError)
              throw new AgentSetupError(
                "OpenCode configuration outcome could not be restored safely.",
                "AGENT_VERIFICATION_FAILED",
                { cause: error.message },
              );
            throw error;
          }
          if (openCodePlan!.status === "installed")
            physicalWrites.push({
              path: openCodePlan!.filePath,
              asset: "mcp_config",
              status: "installed",
            });
        } else if (inspection.status === "repairable") {
          await repairMcp(
            agent,
            detection,
            mcpContext,
            environment,
            timeoutMs,
            workingDirectoryFor(context, agent, neutralDirectory),
          );
        } else {
          await configureMcp(
            agent,
            detection,
            mcpContext,
            environment,
            timeoutMs,
            workingDirectoryFor(context, agent, neutralDirectory),
          );
        }
      } else if (agent === "opencode") {
        await verifyOpenCode(detection, environment, timeoutMs, {
          nodeExecutable,
          serverEntryPath: options.serverEntryPath,
        });
      }
      await verifyManagedAssetPlans(skillPlan, guidancePlan, applyContext);
      // "skill_only" means the guidance travels inside the skill, so a skipped skill leaves none.
      const plannedGuidance = options.skipGuidance ? undefined : guidanceStatuses.get(agent)!;
      const guidance =
        options.skipSkill && plannedGuidance === "skill_only" ? undefined : plannedGuidance;
      completed.push({
        agent,
        executable: detection.executable!,
        version: detection.version,
        mcp: inspection.status === "current" ? "unchanged" : "configured",
        ...(options.skipSkill ? {} : { skill: skillStatuses.get(agent)! }),
        ...(guidance === undefined ? {} : { guidance }),
      });
    } catch (error) {
      if (error instanceof AgentSetupError) {
        throw new AgentSetupError(error.message, error.code, {
          cause: error.details,
          completed,
          skills: skillPlan.installations,
          guidance: guidancePlan.installations,
          completed_writes: physicalWrites,
        });
      }
      throw error;
    }
  }

  return {
    version: 2,
    status: "ok",
    command: "setup",
    server: { name: MCP_SERVER_NAME, command: nodeExecutable, args: [options.serverEntryPath] },
    agents: completed,
    ...(projectScope ? { scope: options.scope as Exclude<AgentMcpScope, "user"> } : {}),
    correlation_id: correlationId,
    physical_writes: physicalWrites,
  };
}

export function plannedCommand(
  command: AgentCommand,
  flags: Pick<PlannedAgentCommand, "conditional" | "isolated_config"> = {},
): PlannedAgentCommand {
  return {
    args: [...command.args],
    ...(command.stdin === undefined ? {} : { stdin: command.stdin }),
    ...flags,
  };
}

function plannedMcpCommands(
  context: AgentSetupContext,
  agent: AgentId,
  openCodePlan: OpenCodeConfigPlan | undefined,
): Pick<AgentSetupPlanItem, "inspect" | "branches"> {
  const conflict = { stop: "AGENT_MCP_CONFLICT" };
  const commands = getAgentTarget(agent).mcp.commands;
  if (commands === undefined) {
    // OpenCode: the preflight reads the effective configuration; a missing entry is written to
    // the configuration file, and both branches verify the result.
    const isolated = { isolated_config: true } as const;
    const verify = [
      plannedCommand(OPENCODE_RESOLVED_CONFIG_COMMAND, isolated),
      plannedCommand(OPENCODE_MCP_LIST_COMMAND, isolated),
    ];
    return {
      inspect: [plannedCommand(OPENCODE_RESOLVED_CONFIG_COMMAND, isolated)],
      branches: {
        ...(openCodePlan?.status === "installed"
          ? { missing: { writes: [openCodePlan.filePath], commands: verify } }
          : {}),
        current: { commands: verify },
        conflict,
      },
    };
  }
  const mcpContext = context.mcpContext;
  const inspect = commands
    .inspectCommands(mcpContext)
    .map((command, index) => plannedCommand(command, index > 0 ? { conditional: true } : {}));
  const register = plannedCommand(commands.registerCommand(mcpContext));
  return {
    inspect,
    branches: {
      missing: { commands: [register, ...inspect] },
      repairable: {
        commands: [
          ...inspect,
          plannedCommand(commands.unregisterCommand(mcpContext)),
          register,
          ...inspect,
        ],
        recovery: {
          commands: [
            ...inspect,
            plannedCommand(commands.registerLegacyCommand(mcpContext), { conditional: true }),
            ...inspect.map((command) => ({ ...command, conditional: true as const })),
          ],
        },
      },
      current: { commands: [] },
      conflict,
      // Only Gemini CLI reports an untrusted working folder.
      ...(agent === "gemini" ? { blocked_untrusted_folder: { stop: "AGENT_TRUST_REQUIRED" } } : {}),
    },
  };
}

/**
 * Plans setup without running an agent command, writing a file, or creating a directory. The file
 * plans are exact, because computing them only reads files. The MCP plan is conditional, because
 * the inspection that selects a branch is itself an agent command; the real run executes the branch
 * that matches what its inspection finds.
 */
export async function planAgentSetup(options: RunAgentSetupOptions): Promise<AgentSetupPlan> {
  const context = await prepareAgentSetup(options);
  const { requested, projectScope, nodeExecutable, detectionMap } = context;
  const openCodePlan = requested.includes("opencode") ? await planOpenCodeFile(context) : undefined;
  const { skillPlan, guidancePlan } = await planManagedAssets(context);

  const files: AgentSetupPlan["files"] = [
    ...skillPlan.files.map((file) => ({
      path: file.path,
      asset: "skill" as const,
      status: file.status,
    })),
    ...guidancePlan.files.map((file) => ({
      path: file.path,
      asset: "guidance" as const,
      status: file.status,
    })),
    ...(openCodePlan === undefined
      ? []
      : [
          {
            path: openCodePlan.filePath,
            asset: "mcp_config" as const,
            status: openCodePlan.status,
            ...(openCodePlan.status === "unchanged" ? {} : { conditional: true as const }),
          },
        ]),
  ];

  return {
    version: 2,
    status: "ok",
    command: "setup",
    dry_run: true,
    server: { name: MCP_SERVER_NAME, command: nodeExecutable, args: [options.serverEntryPath] },
    ...(projectScope ? { scope: options.scope as Exclude<AgentMcpScope, "user"> } : {}),
    files,
    agents: requested.map((agent) => ({
      agent,
      executable: detectionMap.get(agent)!.executable!,
      version_check: { ...plannedCommand(VERSION_COMMAND), cwd: process.cwd() },
      cwd: workingDirectoryFor(context, agent, TEMPORARY_DIRECTORY_PLACEHOLDER) ?? process.cwd(),
      ...plannedMcpCommands(context, agent, openCodePlan),
    })),
  };
}
