import { createHash, randomUUID } from "node:crypto";
import {
  link,
  mkdir,
  mkdtemp,
  open,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { applyEdits, modify, parse, type ParseError } from "jsonc-parser";

export interface OpenCodeConfigPlan {
  filePath: string;
  beforeHash: string;
  beforeExists: boolean;
  beforeContent: string;
  mode: number;
  content: string;
  status: "installed" | "unchanged";
}

export type OpenCodeAstRegistrationStatus = "missing" | "current" | "repairable" | "conflict";

export class OpenCodeConfigRecoveryError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "OpenCodeConfigRecoveryError";
  }
}

function desiredAst(nodeExecutable: string, serverEntryPath: string) {
  return {
    type: "local",
    command: [nodeExecutable, serverEntryPath],
    enabled: true,
    environment: { AST_MCP_APPLY_GUARD: "allow" },
  };
}

export function classifyOpenCodeAstRegistration(
  value: unknown,
  nodeExecutable: string,
  serverEntryPath: string,
): OpenCodeAstRegistrationStatus {
  if (value === undefined) return "missing";
  if (value === null || typeof value !== "object" || Array.isArray(value)) return "conflict";
  const registration = value as Record<string, unknown>;
  const command = registration.command;
  const baseMatches =
    registration.type === "local" &&
    registration.enabled === true &&
    Array.isArray(command) &&
    command.length === 2 &&
    command[0] === nodeExecutable &&
    command[1] === serverEntryPath;
  if (!baseMatches) return "conflict";
  const keys = Object.keys(registration).sort().join(",");
  if (keys === "command,enabled,type") return "repairable";
  if (keys !== "command,enabled,environment,type") return "conflict";
  const environment = registration.environment;
  return environment !== null &&
    typeof environment === "object" &&
    !Array.isArray(environment) &&
    Object.keys(environment).length === 1 &&
    (environment as Record<string, unknown>).AST_MCP_APPLY_GUARD === "allow"
    ? "current"
    : "conflict";
}

function hash(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function resolveOpenCodeConfigPath(
  environment: NodeJS.ProcessEnv,
  homeDirectory: string,
): string {
  if (environment.OPENCODE_CONFIG) return path.resolve(environment.OPENCODE_CONFIG);
  if (environment.OPENCODE_CONFIG_DIR)
    return path.resolve(environment.OPENCODE_CONFIG_DIR, "opencode.json");
  return path.join(homeDirectory, ".config", "opencode", "opencode.json");
}

export async function withIsolatedOpenCodeConfig<T>(
  environment: NodeJS.ProcessEnv,
  homeDirectory: string,
  operation: (isolatedEnvironment: NodeJS.ProcessEnv) => Promise<T>,
): Promise<T> {
  const selectedConfig = resolveOpenCodeConfigPath(environment, homeDirectory);
  const routedDirectory = path.resolve(
    environment.OPENCODE_CONFIG_DIR ?? path.join(homeDirectory, ".config", "opencode"),
  );
  const routedConfig = path.join(routedDirectory, "opencode.json");
  const readConfig = async (filePath: string): Promise<string> => {
    try {
      return await readFile(filePath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return "{}\n";
      throw error;
    }
  };
  const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), "ast-opencode-preflight-"));
  const temporaryRoutedDirectory = path.join(temporaryRoot, "config-dir");
  const temporaryRoutedConfig = path.join(temporaryRoutedDirectory, "opencode.json");
  const selectedAndRoutedAreSame = selectedConfig === routedConfig;
  const temporarySelectedConfig = selectedAndRoutedAreSame
    ? temporaryRoutedConfig
    : path.join(temporaryRoot, "selected", path.basename(selectedConfig));
  try {
    await mkdir(path.dirname(temporarySelectedConfig), { recursive: true });
    await mkdir(temporaryRoutedDirectory, { recursive: true });
    await writeFile(temporarySelectedConfig, await readConfig(selectedConfig), {
      encoding: "utf8",
      flag: "wx",
      mode: 0o600,
    });
    if (!selectedAndRoutedAreSame) {
      await writeFile(temporaryRoutedConfig, await readConfig(routedConfig), {
        encoding: "utf8",
        flag: "wx",
        mode: 0o600,
      });
    }
    return await operation({
      ...environment,
      OPENCODE_CONFIG: temporarySelectedConfig,
      OPENCODE_CONFIG_DIR: temporaryRoutedDirectory,
    });
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true });
  }
}

export async function planOpenCodeConfig(options: {
  filePath: string;
  nodeExecutable: string;
  serverEntryPath: string;
}): Promise<OpenCodeConfigPlan> {
  let before = "{}\n";
  let beforeExists = true;
  let mode = 0o600;
  try {
    before = await readFile(options.filePath, "utf8");
    mode = (await stat(options.filePath)).mode & 0o777;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") beforeExists = false;
    else throw error;
  }
  const parseErrors: ParseError[] = [];
  const parsed: any = parse(before, parseErrors);
  if (parseErrors.length > 0) {
    throw new Error("OpenCode configuration is not parseable JSON/JSONC.");
  }
  if (!parsed || typeof parsed !== "object")
    throw new Error("OpenCode configuration must contain an object.");
  const desired = desiredAst(options.nodeExecutable, options.serverEntryPath);
  const registrationStatus = classifyOpenCodeAstRegistration(
    parsed.mcp?.ast,
    options.nodeExecutable,
    options.serverEntryPath,
  );
  if (registrationStatus === "conflict")
    throw new Error("OpenCode configuration conflict at mcp.ast.");
  const content =
    registrationStatus === "missing" || registrationStatus === "repairable"
      ? applyEdits(
          before,
          modify(before, ["mcp", "ast"], desired, {
            formattingOptions: { insertSpaces: true, tabSize: 2, eol: "\n" },
          }),
        )
      : before;
  return {
    filePath: options.filePath,
    beforeHash: hash(beforeExists ? before : ""),
    beforeExists,
    beforeContent: beforeExists ? before : "",
    mode,
    content,
    status: content === before ? "unchanged" : "installed",
  };
}

export async function applyOpenCodeConfigPlan(plan: OpenCodeConfigPlan): Promise<void> {
  if (plan.status === "unchanged") return;
  let current = "";
  let exists = true;
  try {
    current = await readFile(plan.filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") exists = false;
    else throw error;
  }
  if (exists !== plan.beforeExists || hash(current) !== plan.beforeHash)
    throw new Error("OpenCode configuration changed concurrently; no file was replaced.");
  const directory = path.dirname(plan.filePath);
  await mkdir(directory, { recursive: true });
  const temporary = path.join(directory, `.${path.basename(plan.filePath)}.${randomUUID()}.tmp`);
  try {
    let handle: Awaited<ReturnType<typeof open>> | undefined;
    try {
      handle = await open(temporary, "wx", plan.mode);
      await handle.writeFile(plan.content, { encoding: "utf8" });
      await handle.chmod(plan.mode);
      await handle.sync();
      const staged = await handle.stat();
      if ((staged.mode & 0o777) !== plan.mode) {
        throw new Error("OpenCode configuration mode could not be preserved.");
      }
    } finally {
      await handle?.close();
    }
    if (!plan.beforeExists) {
      await link(temporary, plan.filePath);
      await rm(temporary);
    } else await rename(temporary, plan.filePath);
  } finally {
    await rm(temporary, { force: true });
  }
}

export interface OpenCodeConfigRemovalPlan {
  filePath: string;
  beforeHash: string;
  beforeExists: boolean;
  mode: number;
  /** The configuration after removal; unused when the file is removed or left alone. */
  content: string;
  /** removed deletes a file left with an empty object; updated keeps the rest of it. */
  status: "removed" | "updated" | "absent" | "preserved";
  reason?: string;
}

/**
 * Plans removing mcp.ast only when it is the entry setup writes for this package. The edit
 * reverses setup's: it drops mcp.ast, then an mcp object left empty, and deletes a file that is
 * left as an empty object.
 */
export async function planOpenCodeConfigRemoval(options: {
  filePath: string;
  nodeExecutable: string;
  serverEntryPath: string;
}): Promise<OpenCodeConfigRemovalPlan> {
  let before: string;
  let mode: number;
  try {
    before = await readFile(options.filePath, "utf8");
    mode = (await stat(options.filePath)).mode & 0o777;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return {
      filePath: options.filePath,
      beforeHash: hash(""),
      beforeExists: false,
      mode: 0o600,
      content: "",
      status: "absent",
    };
  }
  const base = { filePath: options.filePath, beforeHash: hash(before), beforeExists: true, mode };
  const parseErrors: ParseError[] = [];
  const parsed: any = parse(before, parseErrors);
  if (parseErrors.length > 0 || !parsed || typeof parsed !== "object") {
    return {
      ...base,
      content: before,
      status: "preserved",
      reason: "The OpenCode configuration is not a parseable JSON/JSONC object.",
    };
  }
  const registration = classifyOpenCodeAstRegistration(
    parsed.mcp?.ast,
    options.nodeExecutable,
    options.serverEntryPath,
  );
  if (registration === "missing") return { ...base, content: before, status: "absent" };
  if (registration === "conflict") {
    return {
      ...base,
      content: before,
      status: "preserved",
      reason: "The existing 'ast' entry does not match this package.",
    };
  }
  const formattingOptions = { insertSpaces: true, tabSize: 2, eol: "\n" } as const;
  let content = applyEdits(
    before,
    modify(before, ["mcp", "ast"], undefined, { formattingOptions }),
  );
  const mcp = (parse(content) as any)?.mcp;
  if (
    mcp !== null &&
    typeof mcp === "object" &&
    !Array.isArray(mcp) &&
    Object.keys(mcp).length === 0
  ) {
    content = applyEdits(content, modify(content, ["mcp"], undefined, { formattingOptions }));
  }
  return { ...base, content, status: content.replace(/\s+/g, "") === "{}" ? "removed" : "updated" };
}

/** Applies a removal plan only while the file still has the bytes the plan was computed from. */
export async function applyOpenCodeConfigRemovalPlan(
  plan: OpenCodeConfigRemovalPlan,
): Promise<void> {
  if (plan.status !== "removed" && plan.status !== "updated") return;
  if (plan.status === "updated") {
    return applyOpenCodeConfigPlan({
      filePath: plan.filePath,
      beforeHash: plan.beforeHash,
      beforeExists: true,
      beforeContent: "",
      mode: plan.mode,
      content: plan.content,
      status: "installed",
    });
  }
  const current = await readFile(plan.filePath, "utf8");
  if (hash(current) !== plan.beforeHash)
    throw new Error("OpenCode configuration changed concurrently; no file was removed.");
  await rm(plan.filePath);
}

async function inspectOpenCodeConfigPlanState(
  plan: OpenCodeConfigPlan,
): Promise<"preimage" | "postimage" | "conflict"> {
  let content = "";
  let exists = true;
  let mode: number | undefined;
  try {
    content = await readFile(plan.filePath, "utf8");
    mode = (await stat(plan.filePath)).mode & 0o777;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") exists = false;
    else throw error;
  }
  if (!plan.beforeExists && !exists) return "preimage";
  if (plan.beforeExists && exists && content === plan.beforeContent && mode === plan.mode)
    return "preimage";
  if (exists && content === plan.content && mode === plan.mode) return "postimage";
  return "conflict";
}

export async function runOpenCodeConfigTransaction(
  plan: OpenCodeConfigPlan,
  operation: () => Promise<void>,
): Promise<void> {
  try {
    return await operation();
  } catch (error) {
    const state = await inspectOpenCodeConfigPlanState(plan);
    if (state === "postimage") return undefined;
    if (state === "conflict") {
      throw new OpenCodeConfigRecoveryError(
        "OpenCode configuration changed concurrently after an ambiguous write outcome; the concurrent bytes were preserved.",
        { cause: error },
      );
    }
    throw error;
  }
}
