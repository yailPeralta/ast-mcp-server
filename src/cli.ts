#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";

import { ZodError } from "zod";
import { BatchExecutionError, parseBatchDocument, runBatchDocument } from "./batch/runner.js";
import { MAX_BATCH_INPUT_BYTES, isPrepareBatchTool } from "./batch/schema.js";
import { CliOutputError, serializeCliSuccess, type CliOutputFormat } from "./cli-output.js";
import { applyPersistedOperation, persistOperationPlan } from "./services/operation-plan-file.js";
import {
  clearSymbolIndexCache,
  inspectSymbolIndexCache,
  SymbolIndexCacheError,
} from "./services/symbol-index-cache.js";
import {
  AgentSetupError,
  detectInstalledAgents,
  locateInstalledAgents,
  planAgentSetup,
  resolveServerEntryPath,
  runAgentSetup,
} from "./services/agent-setup.js";
import { planAgentUninstall, runAgentUninstall } from "./services/agent-uninstall.js";
import {
  installBundledSkill,
  resolveBundledSkillAssets,
  type SkillScope,
  type SkillTargetSelection,
} from "./services/skill-installer.js";
import {
  assertSetupProjectRoot,
  parseSetupArgs,
  parseUninstallArgs,
  SetupUsageError,
  type SetupArgs,
  type UninstallArgs,
} from "./services/setup-args.js";
import {
  promptForAgentSelection,
  agentsToProbe,
  resolveAgentSelection,
  type AgentId,
} from "./services/setup-wizard.js";
import { runUpgradeLease, UpgradeCommandError } from "./services/upgrade-command.js";
import { reconcileUpgrade } from "./services/upgrade-reconcile.js";
import { createUpgradeRuntime, UpgradeCleanupError } from "./services/upgrade-runtime.js";
import { UpgradeError } from "./services/upgrade.js";
import {
  CliProjectDiscoveryError,
  resolveCliBatchProject,
} from "./services/cli-project-discovery.js";
import { runDoctor } from "./services/doctor.js";
import { readManagedGuidanceText } from "./services/managed-guidance.js";

interface CliFailure {
  status: "error";
  command: string | null;
  code: string;
  step_id?: string;
  message: string;
  details?: unknown;
}

class CliError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly exitCode: 1 | 2,
    readonly command: string | null,
    readonly stepId?: string,
    options?: ErrorOptions,
    readonly details?: unknown,
  ) {
    super(message, options);
    this.name = "CliError";
  }
}

function usage(): string {
  return [
    "Usage:",
    "  ast-tool run <pipeline.json|-> [--output-format json|toon]",
    "  ast-tool validate <pipeline.json|->",
    "  ast-tool apply <plan.astplan> --plan-hash <sha256>",
    "  ast-tool cache inspect",
    "  ast-tool cache clear --yes",
    "  ast-tool doctor [--project <config-or-dir>]",
    "  ast-tool guidance",
    "  ast-tool install-skill [claude|hermes|all] [--scope user|project] [--project-root <path>] [--force]",
    "  ast-tool setup [--agents claude,hermes|all --yes] [--force-skill] [--no-skill] [--no-guidance] [--dry-run]",
    "  ast-tool setup --agents claude --yes --no-guidance --scope local|project [--project-root <path>] [--force-skill] [--no-skill] [--dry-run]",
    "  ast-tool uninstall --agents claude,hermes|all --yes [--no-skill] [--no-guidance] [--dry-run]",
    "  ast-tool uninstall --agents claude --yes --no-guidance --scope local|project [--project-root <path>] [--no-skill] [--dry-run]",
    "  ast-tool upgrade [--check]",
  ].join("\n");
}

async function readStdinBounded(): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of process.stdin) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += buffer.length;
    if (bytes > MAX_BATCH_INPUT_BYTES) {
      throw new CliError(
        `Batch input exceeds ${MAX_BATCH_INPUT_BYTES} bytes.`,
        "INPUT_LIMIT",
        2,
        null,
      );
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

async function readBatchInput(source: string): Promise<unknown> {
  const bytes = source === "-" ? await readStdinBounded() : await readFile(source);
  if (bytes.length > MAX_BATCH_INPUT_BYTES) {
    throw new CliError(
      `Batch input is ${bytes.length} bytes; maximum is ${MAX_BATCH_INPUT_BYTES}.`,
      "INPUT_LIMIT",
      2,
      null,
    );
  }
  try {
    return JSON.parse(bytes.toString("utf8"));
  } catch (error) {
    throw new CliError("Batch input is not valid JSON.", "INVALID_JSON", 2, null, undefined, {
      cause: error,
    });
  }
}

function parseApplyArgs(args: string[]): { planFile: string; planHash: string } {
  if (args.length !== 3 || args[1] !== "--plan-hash" || !args[0] || !args[2]) {
    throw new CliError(usage(), "USAGE", 2, "apply");
  }
  return { planFile: args[0], planHash: args[2] };
}

function parseDoctorArgs(args: string[]): { project?: string } {
  if (args.length === 0) return {};
  if (args.length === 2 && args[0] === "--project" && args[1] && !args[1].startsWith("--"))
    return { project: args[1] };
  throw new CliError(usage(), "USAGE", 2, "doctor");
}

interface RunArgs {
  source: string;
  outputFormat: CliOutputFormat;
}

function parseRunArgs(args: string[]): RunArgs {
  let source: string | undefined;
  let outputFormat: CliOutputFormat = "json";
  let outputFormatSeen = false;

  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index]!;
    if (argument === "--output-format") {
      const value = args[index + 1];
      if (outputFormatSeen || (value !== "json" && value !== "toon")) {
        throw new CliError(usage(), "USAGE", 2, "run");
      }
      outputFormat = value;
      outputFormatSeen = true;
      index += 1;
      continue;
    }
    if (source === undefined && !argument.startsWith("--")) {
      source = argument;
      continue;
    }
    throw new CliError(usage(), "USAGE", 2, "run");
  }

  if (!source) throw new CliError(usage(), "USAGE", 2, "run");
  return { source, outputFormat };
}

interface InstallSkillArgs {
  target: SkillTargetSelection;
  scope: SkillScope;
  projectRoot?: string;
  force: boolean;
}

function parseInstallSkillArgs(args: string[]): InstallSkillArgs {
  let target: SkillTargetSelection = "all";
  let targetSeen = false;
  let scope: SkillScope = "user";
  let scopeSeen = false;
  let projectRoot: string | undefined;
  let force = false;

  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index]!;
    if (argument === "--force") {
      if (force) throw new CliError(usage(), "USAGE", 2, "install-skill");
      force = true;
      continue;
    }
    if (argument === "--scope") {
      const value = args[index + 1];
      if (scopeSeen || (value !== "user" && value !== "project")) {
        throw new CliError(usage(), "USAGE", 2, "install-skill");
      }
      scope = value;
      scopeSeen = true;
      index += 1;
      continue;
    }
    if (argument === "--project-root") {
      const value = args[index + 1];
      if (projectRoot !== undefined || !value || value.startsWith("--")) {
        throw new CliError(usage(), "USAGE", 2, "install-skill");
      }
      projectRoot = value;
      index += 1;
      continue;
    }
    if (!targetSeen && (argument === "claude" || argument === "hermes" || argument === "all")) {
      target = argument;
      targetSeen = true;
      continue;
    }
    throw new CliError(usage(), "USAGE", 2, "install-skill");
  }

  if (projectRoot !== undefined && scope !== "project") {
    throw new CliError(usage(), "USAGE", 2, "install-skill");
  }
  return { target, scope, ...(projectRoot ? { projectRoot } : {}), force };
}

function parseSetupCommandArgs(args: string[]): SetupArgs {
  try {
    return parseSetupArgs(args, process.cwd());
  } catch (error) {
    if (error instanceof SetupUsageError) {
      throw new CliError(error.detail ?? usage(), "USAGE", 2, "setup", undefined, { cause: error });
    }
    throw error;
  }
}

function parseUninstallCommandArgs(args: string[]): UninstallArgs {
  try {
    return parseUninstallArgs(args, process.cwd());
  } catch (error) {
    if (error instanceof SetupUsageError) {
      throw new CliError(error.detail ?? usage(), "USAGE", 2, "uninstall", undefined, {
        cause: error,
      });
    }
    throw error;
  }
}

/** Maps a setup or uninstall failure to its CLI error, keeping the agent error code. */
function agentCommandError(error: unknown, command: string, fallbackCode: string): CliError {
  if (error instanceof CliError) return error;
  if (error instanceof AgentSetupError) {
    return new CliError(
      error.message,
      error.code,
      1,
      command,
      undefined,
      { cause: error },
      error.details,
    );
  }
  return new CliError(
    error instanceof Error ? error.message : String(error),
    fallbackCode,
    1,
    command,
    undefined,
    { cause: error },
  );
}

async function parseDocumentForCommand(source: string, command: string) {
  try {
    const input = await readBatchInput(source);
    return parseBatchDocument(await resolveCliBatchProject(input, process.cwd()));
  } catch (error) {
    if (error instanceof CliError) {
      throw new CliError(error.message, error.code, 2, command, error.stepId, { cause: error });
    }
    if (error instanceof CliProjectDiscoveryError) {
      const relativeSource =
        source === "-" ? source : path.relative(process.cwd(), path.resolve(source));
      const shellSource = `'${relativeSource.replaceAll("'", `'\\''`)}'`;
      throw new CliError(error.message, error.code, 2, command, undefined, undefined, {
        continuation: `${error.continuation} Then run: ast-tool ${command} ${shellSource}`,
      });
    }
    const message =
      error instanceof ZodError ? error.issues.map((issue) => issue.message).join("; ") : error;
    throw new CliError(
      message instanceof Error ? message.message : String(message),
      "INVALID_BATCH",
      2,
      command,
      undefined,
      { cause: error },
    );
  }
}

export async function runCli(args: string[]): Promise<unknown> {
  const [command, ...commandArgs] = args;
  if (command === "doctor") {
    const executable = process.argv[1];
    if (!executable) throw new CliError(usage(), "USAGE", 2, command);
    return runDoctor({
      ...parseDoctorArgs(commandArgs),
      cwd: process.cwd(),
      executable,
      environment: process.env,
    });
  }
  if (command === "run" || command === "validate") {
    const runArgs =
      command === "run"
        ? parseRunArgs(commandArgs)
        : commandArgs.length === 1 && commandArgs[0]
          ? { source: commandArgs[0], outputFormat: "json" as const }
          : undefined;
    if (!runArgs) throw new CliError(usage(), "USAGE", 2, command);
    const document = await parseDocumentForCommand(runArgs.source, command);
    if (command === "validate") {
      return {
        version: 1,
        status: "valid",
        step_count: document.steps.length,
      };
    }
    if (
      runArgs.outputFormat === "toon" &&
      document.steps.some((step) => isPrepareBatchTool(step.tool))
    ) {
      throw new CliError(
        "TOON output is available only for read-only batches; prepare results require JSON review coordinates.",
        "INVALID_BATCH",
        2,
        command,
      );
    }
    try {
      return await runBatchDocument(document, {
        persistPreparedOperation: (operationId) => persistOperationPlan(operationId),
      });
    } catch (error) {
      if (error instanceof BatchExecutionError) {
        throw new CliError(error.message, error.code, 1, command, error.stepId, {
          cause: error,
        });
      }
      throw new CliError(
        error instanceof Error ? error.message : String(error),
        "EXECUTION_ERROR",
        1,
        command,
        undefined,
        { cause: error },
      );
    }
  }

  if (command === "cache") {
    const [subcommand, ...cacheArgs] = commandArgs;
    const cacheCommand = subcommand ? `cache ${subcommand}` : "cache";
    const inspectRequested = subcommand === "inspect" && cacheArgs.length === 0;
    const clearRequested =
      subcommand === "clear" && cacheArgs.length === 1 && cacheArgs[0] === "--yes";
    if (!inspectRequested && !clearRequested) {
      throw new CliError(usage(), "USAGE", 2, cacheCommand);
    }
    try {
      return inspectRequested ? await inspectSymbolIndexCache() : await clearSymbolIndexCache();
    } catch (error) {
      if (error instanceof SymbolIndexCacheError) {
        throw new CliError(
          error.message,
          error.code,
          1,
          cacheCommand,
          undefined,
          { cause: error },
          error.details,
        );
      }
      throw new CliError(
        "Cache command failed without exposing host details.",
        "CACHE_ERROR",
        1,
        cacheCommand,
        undefined,
        { cause: error },
      );
    }
  }

  if (command === "apply") {
    const { planFile, planHash } = parseApplyArgs(commandArgs);
    try {
      return await applyPersistedOperation(planFile, planHash);
    } catch (error) {
      throw new CliError(
        error instanceof Error ? error.message : String(error),
        "APPLY_ERROR",
        1,
        command,
        undefined,
        { cause: error },
      );
    }
  }

  if (command === "setup") {
    const options = parseSetupCommandArgs(commandArgs);
    if (options.projectRoot !== undefined) {
      await assertSetupProjectRoot(options.projectRoot).catch((error: unknown) => {
        throw error instanceof SetupUsageError
          ? new CliError(error.message, "USAGE", 2, command, undefined, { cause: error })
          : error;
      });
    }
    try {
      // A dry run only resolves the agents from PATH: the version probe runs each client.
      const detections = await (options.dryRun ? locateInstalledAgents : detectInstalledAgents)({
        agents: agentsToProbe(options.agents),
      });
      let agents: AgentId[];
      if (options.agents === undefined) {
        if (process.stdin.isTTY !== true || process.stderr.isTTY !== true) {
          throw new CliError(
            "Interactive setup requires a TTY. Use --agents claude,hermes --yes for automation.",
            "USAGE",
            2,
            command,
          );
        }
        agents = await promptForAgentSelection(detections, {
          input: process.stdin,
          output: process.stderr,
          signals: process,
        });
        if (agents.length === 0) {
          return { status: "cancelled", command: "setup", agents: [] };
        }
      } else agents = resolveAgentSelection(options.agents, detections);

      const executablePath = process.argv[1];
      if (!executablePath) {
        throw new Error("Cannot resolve the ast-tool executable path.");
      }
      const assets = await resolveBundledSkillAssets(executablePath);
      return await (options.dryRun ? planAgentSetup : runAgentSetup)({
        agents,
        detections,
        sourceSkillPath: assets.skillPath,
        sourceGuidancePath: assets.guidancePath,
        releaseManifestPath: assets.releasesPath,
        serverEntryPath: await resolveServerEntryPath(executablePath),
        forceSkill: options.forceSkill,
        skipSkill: options.noSkill,
        skipGuidance: options.noGuidance,
        ...(options.scope === "user"
          ? {}
          : { scope: options.scope, projectRoot: options.projectRoot }),
      });
    } catch (error) {
      throw agentCommandError(error, command, "SETUP_ERROR");
    }
  }

  if (command === "uninstall") {
    const options = parseUninstallCommandArgs(commandArgs);
    if (options.projectRoot !== undefined) {
      await assertSetupProjectRoot(options.projectRoot).catch((error: unknown) => {
        throw error instanceof SetupUsageError
          ? new CliError(error.message, "USAGE", 2, command, undefined, { cause: error })
          : error;
      });
    }
    try {
      // Like setup: a dry run only resolves the agents from PATH.
      const detections = await (options.dryRun ? locateInstalledAgents : detectInstalledAgents)({
        agents: agentsToProbe(options.agents),
      });
      const executablePath = process.argv[1];
      if (!executablePath) {
        throw new Error("Cannot resolve the ast-tool executable path.");
      }
      const assets = await resolveBundledSkillAssets(executablePath);
      return await (options.dryRun ? planAgentUninstall : runAgentUninstall)({
        agents: resolveAgentSelection(options.agents, detections),
        detections,
        sourceSkillPath: assets.skillPath,
        sourceGuidancePath: assets.guidancePath,
        releaseManifestPath: assets.releasesPath,
        serverEntryPath: await resolveServerEntryPath(executablePath),
        skipSkill: options.noSkill,
        skipGuidance: options.noGuidance,
        ...(options.scope === "user"
          ? {}
          : { scope: options.scope, projectRoot: options.projectRoot }),
      });
    } catch (error) {
      throw agentCommandError(error, command, "UNINSTALL_ERROR");
    }
  }

  if (command === "guidance") {
    if (commandArgs.length !== 0) throw new CliError(usage(), "USAGE", 2, command);
    try {
      const executablePath = process.argv[1];
      if (!executablePath) {
        throw new Error("Cannot resolve the ast-tool executable path.");
      }
      const assets = await resolveBundledSkillAssets(executablePath);
      const guidance = await readManagedGuidanceText(assets.guidancePath);
      return { status: "ok", command: "guidance", ...guidance };
    } catch (error) {
      throw new CliError(
        error instanceof Error ? error.message : String(error),
        "GUIDANCE_ERROR",
        1,
        command,
        undefined,
        { cause: error },
      );
    }
  }

  if (command === "install-skill") {
    const options = parseInstallSkillArgs(commandArgs);
    try {
      const executablePath = process.argv[1];
      if (!executablePath) {
        throw new Error("Cannot resolve the ast-tool executable path.");
      }
      const assets = await resolveBundledSkillAssets(executablePath);
      return await installBundledSkill({
        ...options,
        sourceSkillPath: assets.skillPath,
        releaseManifestPath: assets.releasesPath,
      });
    } catch (error) {
      throw new CliError(
        error instanceof Error ? error.message : String(error),
        "SKILL_INSTALL_ERROR",
        1,
        command,
        undefined,
        { cause: error },
      );
    }
  }

  if (command === "upgrade") {
    try {
      const executable = process.argv[1];
      if (!executable) throw new Error("missing executable");
      const lease = await createUpgradeRuntime(executable);
      return await runUpgradeLease(commandArgs, lease, reconcileUpgrade);
    } catch (error) {
      if (error instanceof UpgradeCommandError) {
        throw new CliError(error.message, "USAGE", 2, command, undefined, { cause: error });
      }
      if (error instanceof UpgradeError) {
        throw new CliError(
          error.message,
          error.code,
          1,
          command,
          undefined,
          { cause: error },
          {
            ...(error.reason ? { reason: error.reason } : {}),
            continuation: error.continuation,
          },
        );
      }
      if (error instanceof UpgradeCleanupError) {
        throw new CliError(error.message, error.code, 1, command, undefined, undefined, {
          cleanup: "required",
          ...(error.primaryCode ? { primary_code: error.primaryCode } : {}),
          continuation: error.continuation,
        });
      }
      throw new CliError(
        "Upgrade failed without exposing host details.",
        "UPGRADE_ERROR",
        1,
        command,
        undefined,
        { cause: error },
      );
    }
  }

  throw new CliError(usage(), "USAGE", 2, command ?? null);
}

function failure(
  error: unknown,
  command: string | null = null,
): { value: CliFailure; exitCode: 1 | 2 } {
  if (error instanceof CliError) {
    return {
      value: {
        status: "error",
        command: error.command,
        code: error.code,
        ...(error.stepId ? { step_id: error.stepId } : {}),
        message: error.message,
        ...(error.details === undefined ? {} : { details: error.details }),
      },
      exitCode: error.exitCode,
    };
  }
  if (error instanceof CliOutputError) {
    return {
      value: {
        status: "error",
        command,
        code: error.code,
        message: error.message,
      },
      exitCode: 1,
    };
  }
  return {
    value: {
      status: "error",
      command: null,
      code: "INTERNAL_ERROR",
      message: error instanceof Error ? error.message : String(error),
    },
    exitCode: 1,
  };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  try {
    const result = await runCli(args);
    const outputFormat = args[0] === "run" ? parseRunArgs(args.slice(1)).outputFormat : "json";
    process.stdout.write(`${serializeCliSuccess(result, outputFormat)}\n`);
    if (args[0] === "doctor") {
      const status = (result as { status?: string }).status;
      process.exitCode = status === "healthy" ? 0 : status === "degraded" ? 1 : 2;
    }
  } catch (error) {
    const failed = failure(error, args[0] ?? null);
    process.stderr.write(`${JSON.stringify(failed.value)}\n`);
    process.exitCode = failed.exitCode;
  }
}

await main();
