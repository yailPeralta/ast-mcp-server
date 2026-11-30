import os from "node:os";
import process from "node:process";
import {
  AgentSetupError,
  commandFailure,
  guidancePlanOptions,
  inspectMcp,
  OPENCODE_RESOLVED_CONFIG_COMMAND,
  plannedCommand,
  prepareAgentSetup,
  skillPlanOptions,
  targetRuntime,
  TEMPORARY_DIRECTORY_PLACEHOLDER,
  VERSION_COMMAND,
  withNeutralDirectory,
  workingDirectoryFor,
  type AgentSetupContext,
  type AgentSetupResult,
  type McpInspection,
  type PlannedAgentCommand,
  type RunAgentSetupOptions,
} from "./agent-setup.js";
import {
  getAgentTarget,
  MCP_SERVER_NAME,
  runAgentCommand,
  type AgentMcpScope,
} from "./agent-targets.js";
import { planManagedGuidanceRemoval, type ManagedGuidanceRemovalPlan } from "./managed-guidance.js";
import {
  applyManagedFilePlan,
  removeManagedFile,
  revalidateManagedFilePlan,
  revalidateManagedFileRemoval,
} from "./managed-file.js";
import { applyManagedBundleRemoval } from "./managed-bundle.js";
import {
  applyOpenCodeConfigRemovalPlan,
  classifyOpenCodeAstRegistration,
  planOpenCodeConfigRemoval,
  resolveOpenCodeConfigPath,
  withIsolatedOpenCodeConfig,
  type OpenCodeConfigRemovalPlan,
} from "./opencode-config.js";
import { planBundledSkillRemoval, type SkillRemovalPlan } from "./skill-installer.js";
import type { AgentId } from "./setup-wizard.js";

/** Uninstall takes setup's options; it has nothing to force. */
export type RunAgentUninstallOptions = Omit<RunAgentSetupOptions, "forceSkill">;

export type AssetRemovalStatus = "removed" | "absent" | "preserved";

export interface AgentUninstallItem {
  agent: AgentId;
  executable: string;
  version?: string;
  mcp: AssetRemovalStatus;
  /** Absent when uninstall ran without the bundled skill. */
  skill?: AssetRemovalStatus;
  /** Absent when uninstall ran without the managed guidance. */
  guidance?: AssetRemovalStatus | "skill_only";
}

/** Something setup may have installed that uninstall left in place, and why. */
export interface UninstallPreserved {
  asset: "skill" | "guidance" | "mcp";
  /** The agent of an MCP registration; files shared by agents carry none. */
  agent?: AgentId;
  path?: string;
  reason: string;
}

export interface UninstallWrite {
  path: string;
  asset: "skill" | "guidance" | "mcp_config";
  /** removed deletes the file; updated keeps its other content. */
  status: "removed" | "updated";
}

export interface AgentUninstallResult {
  version: 2;
  status: "ok";
  command: "uninstall";
  server: AgentSetupResult["server"];
  agents: AgentUninstallItem[];
  scope?: AgentSetupResult["scope"];
  correlation_id: string;
  physical_writes: UninstallWrite[];
  preserved: UninstallPreserved[];
}

/** What uninstall does after the inspection reports a status. */
export type PlannedUninstallBranch =
  { writes?: string[]; commands: PlannedAgentCommand[] } | { preserve: true } | { stop: string };

export interface AgentUninstallPlanItem {
  agent: AgentId;
  executable: string;
  version_check: PlannedAgentCommand & { cwd: string };
  cwd: string;
  inspect: PlannedAgentCommand[];
  /** `shadowed`: the entry is this package's but belongs to a higher-precedence scope. */
  branches: Partial<Record<McpInspection["status"] | "shadowed", PlannedUninstallBranch>>;
}

/** The dry-run result: exact file plans and a conditional MCP plan per agent. */
export interface AgentUninstallPlan {
  version: 2;
  status: "ok";
  command: "uninstall";
  dry_run: true;
  server: AgentSetupResult["server"];
  scope?: AgentSetupResult["scope"];
  files: Array<{
    path: string;
    asset: UninstallWrite["asset"];
    status: UninstallWrite["status"] | "preserved";
    reason?: string;
  }>;
  agents: AgentUninstallPlanItem[];
}

const SKILL_PRESERVED_REASON =
  "The skill files do not match any skill version this package shipped.";

interface UninstallFilePlan {
  skill: SkillRemovalPlan;
  guidance: ManagedGuidanceRemovalPlan;
  openCode?: OpenCodeConfigRemovalPlan;
}

/** Plans every file removal from the planners and destinations setup uses; writes nothing. */
async function planUninstallFiles(context: AgentSetupContext): Promise<UninstallFilePlan> {
  const { options, requested, environment, correlationId } = context;
  let skill: SkillRemovalPlan = { removals: [], bundles: [] };
  try {
    if (!options.skipSkill) skill = await planBundledSkillRemoval(skillPlanOptions(context));
  } catch (error) {
    throw new AgentSetupError(
      error instanceof Error ? error.message : "Skill preflight failed.",
      "SETUP_ASSET_INVALID",
      { asset: "skill", correlation_id: correlationId },
    );
  }
  let guidance: ManagedGuidanceRemovalPlan = { removals: [], files: [] };
  try {
    if (!options.skipGuidance)
      guidance = await planManagedGuidanceRemoval(guidancePlanOptions(context));
  } catch (error) {
    throw new AgentSetupError(
      error instanceof Error ? error.message : "Managed guidance preflight failed.",
      "AGENT_GUIDANCE_CONFLICT",
      { asset: "guidance", correlation_id: correlationId },
    );
  }
  let openCode: OpenCodeConfigRemovalPlan | undefined;
  if (requested.includes("opencode")) {
    openCode = await planOpenCodeConfigRemoval({
      filePath: resolveOpenCodeConfigPath(environment, environment.HOME ?? os.homedir()),
      nodeExecutable: context.nodeExecutable,
      serverEntryPath: options.serverEntryPath,
    }).catch((error: unknown) => {
      throw new AgentSetupError(
        error instanceof Error ? error.message : "OpenCode configuration preflight failed.",
        "AGENT_MCP_CONFLICT",
        { agent: "opencode", correlation_id: correlationId },
      );
    });
  }
  return { skill, guidance, ...(openCode === undefined ? {} : { openCode }) };
}

function plannedFiles(plan: UninstallFilePlan): AgentUninstallPlan["files"] {
  const files: AgentUninstallPlan["files"] = [];
  for (const bundle of plan.skill.bundles) {
    if (bundle.status === "preserved") {
      files.push({
        path: bundle.destinationRoot,
        asset: "skill",
        status: "preserved",
        reason: SKILL_PRESERVED_REASON,
      });
    }
    for (const file of bundle.files)
      files.push({ path: file.path, asset: "skill", status: "removed" });
  }
  for (const file of plan.guidance.files) {
    files.push({
      path: file.plan.path,
      asset: "guidance",
      status: file.action === "remove" ? "removed" : "updated",
    });
  }
  const preservedGuidance = new Set<string>();
  for (const removal of plan.guidance.removals) {
    if (removal.status !== "preserved" || preservedGuidance.has(removal.path!)) continue;
    preservedGuidance.add(removal.path!);
    files.push({
      path: removal.path!,
      asset: "guidance",
      status: "preserved",
      reason: removal.reason!,
    });
  }
  const openCode = plan.openCode;
  if (openCode?.status === "removed" || openCode?.status === "updated") {
    files.push({ path: openCode.filePath, asset: "mcp_config", status: openCode.status });
  } else if (openCode?.status === "preserved") {
    files.push({
      path: openCode.filePath,
      asset: "mcp_config",
      status: "preserved",
      reason: openCode.reason!,
    });
  }
  return files;
}

/** Removes the skill and guidance files; every plan is revalidated before the first change. */
async function applyAssetRemovals(plan: UninstallFilePlan): Promise<UninstallWrite[]> {
  const writes: UninstallWrite[] = [];
  try {
    for (const bundle of plan.skill.bundles)
      for (const file of bundle.files) await revalidateManagedFileRemoval(file);
    for (const file of plan.guidance.files) {
      if (file.action === "remove") await revalidateManagedFileRemoval(file.plan);
      else await revalidateManagedFilePlan(file.plan);
    }
    for (const bundle of plan.skill.bundles) {
      await applyManagedBundleRemoval(bundle, (file) =>
        writes.push({ path: file.path, asset: "skill", status: "removed" }),
      );
    }
    for (const file of plan.guidance.files) {
      if (file.action === "remove") await removeManagedFile(file.plan);
      else await applyManagedFilePlan(file.plan);
      writes.push({
        path: file.plan.path,
        asset: "guidance",
        status: file.action === "remove" ? "removed" : "updated",
      });
    }
    return writes;
  } catch (error) {
    throw new AgentSetupError(
      error instanceof Error ? error.message : "Managed asset removal failed.",
      "AGENT_ASSET_APPLY_FAILED",
      {
        completed_writes: writes,
        pending: plannedFiles(plan).filter(
          (file) =>
            file.status !== "preserved" &&
            file.asset !== "mcp_config" &&
            !writes.some((write) => write.path === file.path),
        ),
      },
    );
  }
}

async function verifyOpenCodeRemoved(context: AgentSetupContext): Promise<void> {
  const { environment, timeoutMs, nodeExecutable, options } = context;
  await withIsolatedOpenCodeConfig(
    environment,
    environment.HOME ?? os.homedir(),
    async (isolatedEnvironment) => {
      const runtime = targetRuntime(
        context.detectionMap.get("opencode")!,
        isolatedEnvironment,
        timeoutMs,
      );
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
      const status = classifyOpenCodeAstRegistration(
        config?.mcp?.ast,
        nodeExecutable,
        options.serverEntryPath,
      );
      if (status === "current" || status === "repairable") {
        throw new AgentSetupError(
          "OpenCode still resolves the ast server after its entry was removed.",
          "AGENT_VERIFICATION_FAILED",
          { agent: "opencode" },
        );
      }
    },
  );
}

function shadowedReason(shadowedBy: AgentMcpScope, requested: AgentMcpScope): string {
  return `The 'ast' entry of this package is registered at the higher-precedence ${shadowedBy} scope, not the requested ${requested} scope.`;
}

/** Unregisters an entry that inspection authenticated as ours, then verifies it is gone. */
async function unregisterMcp(
  context: AgentSetupContext,
  agent: AgentId,
  workingDirectory: string | undefined,
): Promise<void> {
  const target = getAgentTarget(agent);
  const runtime = targetRuntime(
    context.detectionMap.get(agent)!,
    context.environment,
    context.timeoutMs,
    workingDirectory,
  );
  const removed = await target.mcp.unregister(runtime, context.mcpContext);
  if (!target.mcp.removalAccepted(removed)) throw commandFailure(agent, "MCP removal", removed);
  const verified = await inspectMcp(
    agent,
    context.detectionMap.get(agent)!,
    context.mcpContext,
    context.environment,
    context.timeoutMs,
    workingDirectory,
  );
  if (verified.status !== "missing") {
    throw new AgentSetupError(
      `${target.label} removed the MCP registration but verification still finds it.`,
      "AGENT_VERIFICATION_FAILED",
      { agent, inspection: verified },
    );
  }
}

function serverOf(context: AgentSetupContext): AgentSetupResult["server"] {
  return {
    name: MCP_SERVER_NAME,
    command: context.nodeExecutable,
    args: [context.options.serverEntryPath],
  };
}

function scopeOf(context: AgentSetupContext): Pick<AgentUninstallResult, "scope"> {
  return context.projectScope
    ? { scope: context.options.scope as Exclude<AgentMcpScope, "user"> }
    : {};
}

function assetStatuses(
  context: AgentSetupContext,
  plan: UninstallFilePlan,
  agent: AgentId,
): Pick<AgentUninstallItem, "skill" | "guidance"> {
  const { options } = context;
  const skill = options.skipSkill
    ? undefined
    : plan.skill.removals.find((removal) => removal.target === agent)!.status;
  const plannedGuidance = options.skipGuidance
    ? undefined
    : plan.guidance.removals.find((removal) => removal.agent === agent)!.status;
  // "skill_only" means the guidance travels inside the skill, so a skipped skill leaves none.
  const guidance =
    options.skipSkill && plannedGuidance === "skill_only" ? undefined : plannedGuidance;
  return {
    ...(skill === undefined ? {} : { skill }),
    ...(guidance === undefined ? {} : { guidance }),
  };
}

/**
 * Removes what setup installed for the requested agents and scope. It derives every file and
 * command from setup's planners and command builders, removes only what still matches what setup
 * writes, and reports everything else as preserved.
 */
export async function runAgentUninstall(
  options: RunAgentUninstallOptions,
): Promise<AgentUninstallResult> {
  return withNeutralDirectory((neutralDirectory) =>
    runAgentUninstallFrom(options, neutralDirectory),
  );
}

async function runAgentUninstallFrom(
  options: RunAgentUninstallOptions,
  neutralDirectory: string,
): Promise<AgentUninstallResult> {
  const context = await prepareAgentSetup(options);
  const { requested, correlationId, detectionMap, mcpContext } = context;
  const requestedScope = mcpContext.scope ?? "user";

  const inspections = new Map<AgentId, McpInspection>();
  for (const agent of requested) {
    if (agent === "opencode") continue;
    inspections.set(
      agent,
      await inspectMcp(
        agent,
        detectionMap.get(agent)!,
        mcpContext,
        context.environment,
        context.timeoutMs,
        workingDirectoryFor(context, agent, neutralDirectory),
      ),
    );
  }
  const blocked = [...inspections.values()].find(
    (item) => item.status === "blocked_untrusted_folder",
  );
  if (blocked !== undefined) {
    throw new AgentSetupError(
      `${getAgentTarget(blocked.agent).label} requires the working folder to be trusted before uninstall.`,
      "AGENT_TRUST_REQUIRED",
      { agent: blocked.agent, correlation_id: correlationId },
    );
  }

  const plan = await planUninstallFiles(context);
  const physicalWrites = await applyAssetRemovals(plan);
  const preserved: UninstallPreserved[] = plannedFiles(plan)
    .filter((file) => file.status === "preserved" && file.asset !== "mcp_config")
    .map((file) => ({
      asset: file.asset as "skill" | "guidance",
      path: file.path,
      reason: file.reason!,
    }));

  const completed: AgentUninstallItem[] = [];
  for (const agent of requested) {
    const detection = detectionMap.get(agent)!;
    let mcp: AssetRemovalStatus;
    try {
      if (agent === "opencode") {
        const openCode = plan.openCode!;
        if (openCode.status === "removed" || openCode.status === "updated") {
          await applyOpenCodeConfigRemovalPlan(openCode);
          physicalWrites.push({
            path: openCode.filePath,
            asset: "mcp_config",
            status: openCode.status,
          });
          await verifyOpenCodeRemoved(context);
          mcp = "removed";
        } else if (openCode.status === "preserved") {
          preserved.push({
            asset: "mcp",
            agent,
            path: openCode.filePath,
            reason: openCode.reason!,
          });
          mcp = "preserved";
        } else mcp = "absent";
      } else {
        const inspection = inspections.get(agent)!;
        if (inspection.status === "missing") mcp = "absent";
        else if (inspection.status === "conflict") {
          preserved.push({ asset: "mcp", agent, reason: inspection.detail! });
          mcp = "preserved";
        } else if (inspection.shadowedBy !== undefined) {
          preserved.push({
            asset: "mcp",
            agent,
            reason: shadowedReason(inspection.shadowedBy, requestedScope),
          });
          mcp = "preserved";
        } else {
          await unregisterMcp(
            context,
            agent,
            workingDirectoryFor(context, agent, neutralDirectory),
          );
          mcp = "removed";
        }
      }
    } catch (error) {
      if (error instanceof AgentSetupError) {
        throw new AgentSetupError(error.message, error.code, {
          cause: error.details,
          completed,
          completed_writes: physicalWrites,
          preserved,
        });
      }
      throw error;
    }
    completed.push({
      agent,
      executable: detection.executable!,
      version: detection.version,
      mcp,
      ...assetStatuses(context, plan, agent),
    });
  }

  return {
    version: 2,
    status: "ok",
    command: "uninstall",
    server: serverOf(context),
    agents: completed,
    ...scopeOf(context),
    correlation_id: correlationId,
    physical_writes: physicalWrites,
    preserved,
  };
}

function plannedUninstallMcp(
  context: AgentSetupContext,
  agent: AgentId,
  openCode: OpenCodeConfigRemovalPlan | undefined,
): Pick<AgentUninstallPlanItem, "inspect" | "branches"> {
  const target = getAgentTarget(agent);
  const commands = target.mcp.commands;
  if (commands === undefined) {
    // OpenCode: the configuration file plan is exact, so it alone selects the branch.
    if (openCode?.status === "removed" || openCode?.status === "updated") {
      return {
        inspect: [],
        branches: {
          current: {
            writes: [openCode.filePath],
            commands: [plannedCommand(OPENCODE_RESOLVED_CONFIG_COMMAND, { isolated_config: true })],
          },
        },
      };
    }
    return {
      inspect: [],
      branches:
        openCode?.status === "preserved"
          ? { conflict: { preserve: true } }
          : { missing: { commands: [] } },
    };
  }
  const inspect = commands
    .inspectCommands(context.mcpContext)
    .map((command, index) => plannedCommand(command, index > 0 ? { conditional: true } : {}));
  const unregister = {
    commands: [plannedCommand(commands.unregisterCommand(context.mcpContext)), ...inspect],
  };
  return {
    inspect,
    branches: {
      missing: { commands: [] },
      current: unregister,
      repairable: unregister,
      ...("scopeFollowsWorkingDirectory" in target ? { shadowed: { preserve: true } } : {}),
      conflict: { preserve: true },
      // Only Gemini CLI reports an untrusted working folder.
      ...(agent === "gemini" ? { blocked_untrusted_folder: { stop: "AGENT_TRUST_REQUIRED" } } : {}),
    },
  };
}

/**
 * Plans uninstall without running an agent command, writing a file, or creating a directory. The
 * file plans are exact; the MCP plan is conditional on the inspection the real run performs.
 */
export async function planAgentUninstall(
  options: RunAgentUninstallOptions,
): Promise<AgentUninstallPlan> {
  const context = await prepareAgentSetup(options);
  const plan = await planUninstallFiles(context);
  return {
    version: 2,
    status: "ok",
    command: "uninstall",
    dry_run: true,
    server: serverOf(context),
    ...scopeOf(context),
    files: plannedFiles(plan),
    agents: context.requested.map((agent) => ({
      agent,
      executable: context.detectionMap.get(agent)!.executable!,
      version_check: { ...plannedCommand(VERSION_COMMAND), cwd: process.cwd() },
      cwd: workingDirectoryFor(context, agent, TEMPORARY_DIRECTORY_PLACEHOLDER) ?? process.cwd(),
      ...plannedUninstallMcp(context, agent, plan.openCode),
    })),
  };
}
