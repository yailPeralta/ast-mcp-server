import { stat } from "node:fs/promises";
import path from "node:path";
import type { AgentMcpScope } from "./agent-targets.js";
import { parseAgentsArgument, type AgentSelectionRequest } from "./setup-wizard.js";

export type SetupScope = AgentMcpScope;

export interface SetupArgs {
  agents?: AgentSelectionRequest;
  yes: boolean;
  forceSkill: boolean;
  noSkill: boolean;
  noGuidance: boolean;
  /** Plans setup without running an agent command or writing a file. */
  dryRun: boolean;
  scope: SetupScope;
  /** Absolute project root; present only for the local and project scopes. */
  projectRoot?: string;
}

/** A setup usage error; without a detail the caller reports the command usage. */
export class SetupUsageError extends Error {
  constructor(readonly detail?: string) {
    super(detail ?? "Invalid setup arguments.");
    this.name = "SetupUsageError";
  }
}

function isSetupScope(value: string | undefined): value is SetupScope {
  return value === "user" || value === "local" || value === "project";
}

function optionValue(args: string[], index: number): string | undefined {
  const value = args[index + 1];
  return value && !value.startsWith("--") ? value : undefined;
}

/** What uninstall accepts: setup's non-interactive options without --force-skill. */
export type UninstallArgs = Omit<SetupArgs, "forceSkill" | "agents" | "yes"> & {
  agents: AgentSelectionRequest;
  yes: true;
};

export function parseSetupArgs(args: string[], cwd: string): SetupArgs {
  return parseAgentCommandArgs(args, cwd, "setup");
}

/** Applies every setup usage rule; uninstall also requires --agents and --yes. */
export function parseUninstallArgs(args: string[], cwd: string): UninstallArgs {
  if (args.includes("--force-skill")) throw new SetupUsageError();
  const parsed = parseAgentCommandArgs(args, cwd, "uninstall");
  if (parsed.agents === undefined) throw new SetupUsageError();
  return {
    agents: parsed.agents,
    yes: true,
    noSkill: parsed.noSkill,
    noGuidance: parsed.noGuidance,
    dryRun: parsed.dryRun,
    scope: parsed.scope,
    ...(parsed.projectRoot === undefined ? {} : { projectRoot: parsed.projectRoot }),
  };
}

function parseAgentCommandArgs(
  args: string[],
  cwd: string,
  command: "setup" | "uninstall",
): SetupArgs {
  let agents: AgentSelectionRequest | undefined;
  let yes = false;
  let forceSkill = false;
  let noSkill = false;
  let noGuidance = false;
  let dryRun = false;
  let scope: SetupScope | undefined;
  let projectRoot: string | undefined;

  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index]!;
    if (argument === "--agents") {
      const value = optionValue(args, index);
      if (agents !== undefined || value === undefined) throw new SetupUsageError();
      try {
        agents = parseAgentsArgument(value);
      } catch (error) {
        throw new SetupUsageError(error instanceof Error ? error.message : String(error));
      }
      index += 1;
      continue;
    }
    if (argument === "--scope") {
      const value = optionValue(args, index);
      if (scope !== undefined || !isSetupScope(value)) throw new SetupUsageError();
      scope = value;
      index += 1;
      continue;
    }
    if (argument === "--project-root") {
      const value = optionValue(args, index);
      if (projectRoot !== undefined || value === undefined) throw new SetupUsageError();
      projectRoot = value;
      index += 1;
      continue;
    }
    if (argument === "--yes") {
      if (yes) throw new SetupUsageError();
      yes = true;
      continue;
    }
    if (argument === "--force-skill") {
      if (forceSkill) throw new SetupUsageError();
      forceSkill = true;
      continue;
    }
    if (argument === "--no-skill") {
      if (noSkill) throw new SetupUsageError();
      noSkill = true;
      continue;
    }
    if (argument === "--no-guidance") {
      if (noGuidance) throw new SetupUsageError();
      noGuidance = true;
      continue;
    }
    if (argument === "--dry-run") {
      if (dryRun) throw new SetupUsageError();
      dryRun = true;
      continue;
    }
    throw new SetupUsageError();
  }

  if (noSkill && forceSkill) throw new SetupUsageError();
  const effectiveScope = scope ?? "user";
  if (
    effectiveScope !== "user" &&
    (!Array.isArray(agents) || agents.length !== 1 || agents[0] !== "claude")
  ) {
    throw new SetupUsageError(
      `The ${effectiveScope} scope is supported only for Claude Code in non-interactive ${command}; use --agents claude --yes.`,
    );
  }
  if (command === "uninstall" && (agents === undefined || !yes)) {
    throw new SetupUsageError("Uninstall is non-interactive and requires both --agents and --yes.");
  }
  if ((agents === undefined) === yes) {
    throw new SetupUsageError(
      "Non-interactive setup requires both --agents and --yes; interactive setup accepts neither.",
    );
  }
  // "all" and the interactive prompt both detect the installed agents, which runs each client.
  if (dryRun && !Array.isArray(agents)) {
    throw new SetupUsageError(
      "--dry-run requires an explicit --agents list and --yes; it cannot detect installed agents.",
    );
  }
  const base = {
    ...(agents === undefined ? {} : { agents }),
    yes,
    forceSkill,
    noSkill,
    noGuidance,
    dryRun,
    scope: effectiveScope,
  };
  if (effectiveScope === "user") {
    if (projectRoot !== undefined) throw new SetupUsageError();
    return base;
  }
  if (!noGuidance) {
    throw new SetupUsageError(
      `The ${effectiveScope} scope has no project destination for the managed guidance; pass --no-guidance.`,
    );
  }
  return { ...base, projectRoot: path.resolve(cwd, projectRoot ?? cwd) };
}

/** Matches install-skill: the project root must be an existing directory. */
export async function assertSetupProjectRoot(projectRoot: string): Promise<void> {
  const info = await stat(projectRoot).catch(() => undefined);
  if (!info?.isDirectory()) {
    throw new SetupUsageError(`Project root does not exist or is not a directory: ${projectRoot}`);
  }
}
