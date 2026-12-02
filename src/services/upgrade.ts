import path from "node:path";

const PACKAGE = "ast-mcp-server";
/**
 * Continuation for installations whose provenance is not a supported global npm or Volta
 * install. Rerunning `ast-tool upgrade` would fail the same way, so it is never suggested.
 */
export const UPGRADE_PROVENANCE_CONTINUATION =
  "This installation is managed outside ast-tool; upgrade it through whoever manages it.";

interface PackageRecord {
  name?: unknown;
  version?: unknown;
  bin?: unknown;
}
export type UpgradeProvenance = "npm" | "volta";
export interface UpgradeRuntime {
  packageRoot: string;
  cliExecutable: string;
  nodeExecutable: string;
  npmCliExecutable?: string;
  voltaExecutable?: string;
  platform: NodeJS.Platform;
  realpath(path: string): Promise<string>;
  directDirectory(path: string): Promise<boolean>;
  readPackage(packageRoot: string): Promise<PackageRecord>;
  latestVersion(provenance: UpgradeProvenance): Promise<string>;
  run(executable: string, args: readonly string[]): Promise<string>;
}
export interface UpgradeInspection {
  version: 1;
  status: "ok";
  current_version: string;
  latest_version: string;
  provenance: UpgradeProvenance;
  update_available: boolean;
  action: "ast-tool upgrade";
  restart_required: boolean;
}
export interface UpgradePlan extends UpgradeInspection {
  package_root: string;
  cli_executable: string;
  install_executable: string;
  install_args: string[];
}

type UpgradeErrorCode =
  "UPGRADE_PROVENANCE_UNSUPPORTED" | "UPGRADE_INSPECTION_FAILED" | "UPGRADE_VERIFICATION_FAILED";
export type UpgradeRegistryFailureReason = "registry_command_failed" | "registry_response_invalid";
export type UpgradeInspectionFailureReason = UpgradeRegistryFailureReason | "version_invalid";

const ISSUES_URL = "https://github.com/yailPeralta/ast-mcp-server/issues";
const INSPECTION_CONTINUATIONS: Record<UpgradeInspectionFailureReason, string> = {
  registry_command_failed:
    "Check that `npm view ast-mcp-server version` works in this shell, then run: ast-tool upgrade --check",
  registry_response_invalid: `Report the output of \`npm --version\` at ${ISSUES_URL}, then run: ast-tool upgrade --check`,
  version_invalid: `Report the output of \`npm view ast-mcp-server version\` at ${ISSUES_URL}, then run: ast-tool upgrade --check`,
};

export class UpgradeError extends Error {
  constructor(
    readonly code: UpgradeErrorCode,
    message: string,
    readonly continuation = UPGRADE_PROVENANCE_CONTINUATION,
    readonly reason?: UpgradeInspectionFailureReason,
  ) {
    super(message);
    this.name = "UpgradeError";
  }
}

/** Thrown by a runtime's latestVersion; carries only a typed reason, never host output. */
export class UpgradeRegistryError extends Error {
  constructor(readonly reason: UpgradeRegistryFailureReason) {
    super(
      reason === "registry_command_failed"
        ? "registry command failed"
        : "invalid registry response",
    );
    this.name = "UpgradeRegistryError";
  }
}

function failInspection(reason: UpgradeInspectionFailureReason, message: string): never {
  throw new UpgradeError(
    "UPGRADE_INSPECTION_FAILED",
    message,
    INSPECTION_CONTINUATIONS[reason],
    reason,
  );
}

function fail(code: UpgradeErrorCode, message: string): never {
  throw new UpgradeError(code, message);
}
function paths(platform: NodeJS.Platform) {
  return platform === "win32" ? path.win32 : path.posix;
}
function same(a: string, b: string, platform: NodeJS.Platform): boolean {
  return platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}
function inside(root: string, target: string, platform: NodeJS.Platform): boolean {
  const p = paths(platform);
  const relative = p.relative(root, target);
  return relative !== ".." && !relative.startsWith(`..${p.sep}`) && !p.isAbsolute(relative);
}
async function canonical(runtime: UpgradeRuntime, value: string): Promise<string> {
  return runtime
    .realpath(value)
    .catch(() => fail("UPGRADE_PROVENANCE_UNSUPPORTED", "Package ownership could not be proven."));
}

function packageFields(record: PackageRecord, platform: NodeJS.Platform) {
  const bins = record.bin as Record<string, unknown> | null;
  if (
    record.name !== PACKAGE ||
    typeof record.version !== "string" ||
    !record.version ||
    !bins ||
    typeof bins["ast-tool"] !== "string" ||
    typeof bins["ast-mcp-server"] !== "string"
  ) {
    fail("UPGRADE_PROVENANCE_UNSUPPORTED", "Package identity or bins are unsupported.");
  }
  const p = paths(platform);
  for (const value of [bins["ast-tool"], bins["ast-mcp-server"]] as string[]) {
    if (p.isAbsolute(value) || p.normalize(value).startsWith(`..${p.sep}`)) {
      fail("UPGRADE_PROVENANCE_UNSUPPORTED", "Package executable location is unsafe.");
    }
  }
  return { version: record.version, cli: bins["ast-tool"], server: bins["ast-mcp-server"] };
}
async function readPackage(runtime: UpgradeRuntime, root: string) {
  try {
    return packageFields(await runtime.readPackage(root), runtime.platform);
  } catch (error) {
    if (error instanceof UpgradeError) throw error;
    fail("UPGRADE_PROVENANCE_UNSUPPORTED", "Package metadata could not be verified.");
  }
}

interface Proof {
  kind: UpgradeProvenance;
  executable: string;
  args: string[];
}

const NPM_REDACTION = "***";
const NPM_REDACTED_CONTINUATION =
  "If this is a global npm install, upgrade it with: npm install --global ast-mcp-server@latest; otherwise upgrade it through whoever manages it.";
/** Mirrors @npmcli/redact, which npm >= 11 applies to everything it prints (issue #543). */
function redactLikeNpm(value: string): string {
  return value
    .replace(/\b(npms?_)[a-zA-Z0-9]{36,48}\b/gi, `npm_${NPM_REDACTION}`)
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, NPM_REDACTION);
}
/**
 * npm prints redacted paths with no opt-out, and its other channels resolve `node` through
 * PATH. A redacted path is accepted only as the redaction of the install's own location; the
 * existence and canonical ownership checks below still apply to the result.
 */
function unredact(printed: string, candidate: string): string | undefined {
  if (!printed.includes(NPM_REDACTION)) return printed;
  return redactLikeNpm(candidate) === printed ? candidate : undefined;
}

async function proveNpm(
  runtime: UpgradeRuntime,
  packageRoot: string,
): Promise<Proof | "redacted" | undefined> {
  if (!runtime.npmCliExecutable) return;
  const p = paths(runtime.platform);
  try {
    const node = await canonical(runtime, runtime.nodeExecutable);
    const npmCli = await canonical(runtime, runtime.npmCliExecutable);
    const toolchainRoot =
      runtime.platform === "win32" ? p.dirname(node) : p.resolve(p.dirname(node), "..");
    if (
      p.basename(npmCli).toLowerCase() !== "npm-cli.js" ||
      !inside(toolchainRoot, npmCli, runtime.platform)
    )
      return;
    const [rootText, prefixText] = await Promise.all([
      runtime.run(runtime.nodeExecutable, [npmCli, "root", "--global"]),
      runtime.run(runtime.nodeExecutable, [npmCli, "prefix", "--global"]),
    ]);
    const candidateRoot = p.dirname(packageRoot);
    const printedRoot = unredact(rootText.trim(), candidateRoot);
    const printedPrefix = unredact(
      prefixText.trim(),
      runtime.platform === "win32" ? p.dirname(candidateRoot) : p.dirname(p.dirname(candidateRoot)),
    );
    if (printedRoot === undefined || printedPrefix === undefined) return "redacted";
    const lexicalRoot = p.resolve(printedRoot);
    const lexicalPackage = p.join(lexicalRoot, PACKAGE);
    if (!p.isAbsolute(printedRoot) || !(await runtime.directDirectory(lexicalPackage))) return;
    const root = await canonical(runtime, lexicalRoot);
    const prefix = await canonical(runtime, printedPrefix);
    const expectedRoot = await canonical(
      runtime,
      runtime.platform === "win32"
        ? p.join(prefix, "node_modules")
        : p.join(prefix, "lib", "node_modules"),
    );
    const expectedPackage = await canonical(runtime, lexicalPackage);
    if (
      !same(root, expectedRoot, runtime.platform) ||
      !same(expectedPackage, packageRoot, runtime.platform)
    )
      return;
    return {
      kind: "npm",
      executable: runtime.nodeExecutable,
      args: [npmCli, "install", "--global", `${PACKAGE}@latest`, "--ignore-scripts"],
    };
  } catch {
    return;
  }
}

async function proveVolta(runtime: UpgradeRuntime): Promise<Proof | undefined> {
  if (!runtime.voltaExecutable) return;
  try {
    const [tool, node] = await Promise.all([
      runtime.run(runtime.voltaExecutable, ["which", "ast-tool"]),
      runtime.run(runtime.voltaExecutable, ["which", "node"]),
    ]);
    if (
      !same(
        await canonical(runtime, tool.trim()),
        await canonical(runtime, runtime.cliExecutable),
        runtime.platform,
      ) ||
      !same(
        await canonical(runtime, node.trim()),
        await canonical(runtime, runtime.nodeExecutable),
        runtime.platform,
      )
    )
      return;
    return {
      kind: "volta",
      executable: runtime.voltaExecutable,
      args: ["install", `${PACKAGE}@latest`],
    };
  } catch {
    return;
  }
}

function versionParts(value: string): [number, number, number, string] | undefined {
  const match = /^(\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.exec(value);
  return match ? [+match[1]!, +match[2]!, +match[3]!, match[4] ?? ""] : undefined;
}
function updateAvailable(current: string, latest: string): boolean {
  const left = versionParts(current);
  const right = versionParts(latest);
  if (!left || !right) failInspection("version_invalid", "Package version is invalid.");
  for (let index = 0; index < 3; index++) {
    if (left[index] !== right[index]) return left[index]! < right[index]!;
  }
  if (!left[3] || !right[3]) return Boolean(left[3]);
  return left[3].localeCompare(right[3], "en", { numeric: true }) < 0;
}

export async function planUpgrade(runtime: UpgradeRuntime): Promise<UpgradePlan> {
  const p = paths(runtime.platform);
  const root = await canonical(runtime, runtime.packageRoot);
  const current = await readPackage(runtime, root);
  const cli = await canonical(runtime, p.resolve(root, current.cli));
  const server = await canonical(runtime, p.resolve(root, current.server));
  if (
    !inside(root, cli, runtime.platform) ||
    !inside(root, server, runtime.platform) ||
    !same(cli, await canonical(runtime, runtime.cliExecutable), runtime.platform)
  ) {
    fail("UPGRADE_PROVENANCE_UNSUPPORTED", "The running CLI does not belong to this package.");
  }
  const [npm, volta] = await Promise.all([proveNpm(runtime, root), proveVolta(runtime)]);
  const proofs = [npm, volta].filter((proof): proof is Proof => typeof proof === "object");
  if (proofs.length === 0 && npm === "redacted") {
    throw new UpgradeError(
      "UPGRADE_PROVENANCE_UNSUPPORTED",
      "npm hid part of its global path, so package ownership could not be proven.",
      NPM_REDACTED_CONTINUATION,
    );
  }
  if (proofs.length !== 1)
    fail("UPGRADE_PROVENANCE_UNSUPPORTED", "Package ownership is ambiguous or unsupported.");
  const proof = proofs[0]!;
  let latest: string;
  try {
    latest = await runtime.latestVersion(proof.kind);
  } catch (error) {
    failInspection(
      error instanceof UpgradeRegistryError ? error.reason : "registry_command_failed",
      "Latest package version could not be verified.",
    );
  }
  const update = updateAvailable(current.version, latest);
  return {
    version: 1,
    status: "ok",
    current_version: current.version,
    latest_version: latest,
    provenance: proof.kind,
    update_available: update,
    action: "ast-tool upgrade",
    restart_required: update,
    package_root: root,
    cli_executable: cli,
    install_executable: proof.executable,
    install_args: proof.args,
  };
}

export async function inspectUpgrade(runtime: UpgradeRuntime): Promise<UpgradeInspection> {
  const plan = await planUpgrade(runtime);
  return {
    version: plan.version,
    status: plan.status,
    current_version: plan.current_version,
    latest_version: plan.latest_version,
    provenance: plan.provenance,
    update_available: plan.update_available,
    action: plan.action,
    restart_required: plan.restart_required,
  };
}

export interface UpgradeResult extends Omit<UpgradeInspection, "status"> {
  status: "current" | "updated";
  installed_version: string;
  new_cli: string;
}

export async function performUpgrade(runtime: UpgradeRuntime): Promise<UpgradeResult> {
  const planned = await planUpgrade(runtime);
  if (!planned.update_available) {
    return {
      ...inspectionFrom(planned),
      status: "current",
      installed_version: planned.current_version,
      new_cli: planned.cli_executable,
    };
  }
  try {
    await runtime.run(planned.install_executable, planned.install_args);
  } catch {
    fail("UPGRADE_VERIFICATION_FAILED", "Package update command failed.");
  }
  let installed: UpgradePlan;
  try {
    installed = await planUpgrade(runtime);
  } catch {
    fail("UPGRADE_VERIFICATION_FAILED", "Updated package verification failed.");
  }
  if (installed.current_version !== installed.latest_version || installed.update_available) {
    fail("UPGRADE_VERIFICATION_FAILED", "Updated package does not match refreshed latest.");
  }
  return {
    ...inspectionFrom(installed),
    status: "updated",
    restart_required: true,
    installed_version: installed.current_version,
    new_cli: installed.cli_executable,
  };
}

function inspectionFrom(plan: UpgradePlan): Omit<UpgradeInspection, "status"> {
  return {
    version: plan.version,
    current_version: plan.current_version,
    latest_version: plan.latest_version,
    provenance: plan.provenance,
    update_available: plan.update_available,
    action: plan.action,
    restart_required: plan.restart_required,
  };
}
