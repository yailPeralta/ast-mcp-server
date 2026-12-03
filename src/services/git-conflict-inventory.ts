import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { listTemplateFiles } from "./angular-templates.js";
import {
  classifyHunk,
  parseConflicts,
  type ConflictHunk,
  type ConflictParse,
  type ConflictSyntax,
  type HunkClassification,
} from "./git-conflict-markers.js";
import type { ProjectContext } from "./project.js";
import { createConfigSnapshot } from "./workspace.js";

export type ConflictFileClass =
  | "typescript"
  | "template"
  | "json"
  | "lockfile"
  | "generated"
  | "project_config"
  | "binary"
  | "unsupported";
export type UnresolvableReason =
  | "lockfile"
  | "generated"
  | "project_config"
  | "binary"
  | "unsupported_type"
  | "non_utf8"
  | "malformed"
  | "outside_program"
  | "outside_template_evidence"
  | "project_unavailable";

/** Canonical absolute paths the project proves; `undefined` evidence means the project failed to load. */
export interface InventoryProject {
  readonly programFiles: ReadonlySet<string>;
  readonly templateFiles: ReadonlySet<string>;
  readonly configFiles: ReadonlySet<string>;
}

export interface InventoryLimits {
  readonly maxEntries?: number;
  readonly maxFileBytes?: number;
}

export interface InventoryFile {
  readonly file: string;
  readonly class: ConflictFileClass;
  readonly resolvable: boolean;
  readonly gate: "typescript_diagnostics" | "angular_template_check" | "json_parse" | null;
  readonly strength: "compiler" | "advisory" | "syntax_only" | null;
  readonly reason?: UnresolvableReason;
  readonly hint?: string;
  readonly malformed?: { readonly line: number; readonly reason: string };
  readonly hunk_count: number;
}

export interface InventoryHunk extends HunkClassification {
  readonly file: string;
  readonly hunk: ConflictHunk;
  /** The file text the hunk offsets index into (shared by every hunk of the file). */
  readonly text: string;
}

export interface ConflictInventory {
  readonly files: readonly InventoryFile[];
  readonly hunks: readonly InventoryHunk[];
  readonly inventory_hash: string;
  readonly scan: {
    readonly files_scanned: number;
    readonly truncated: boolean;
    readonly truncated_reason?: "entry_limit" | "file_size_limit";
    readonly excluded_directories: readonly string[];
  };
}

const MAX_ENTRIES = 50_000;
const MAX_FILE_BYTES = 4 * 1024 * 1024;
const BINARY_PROBE_BYTES = 8000;
const EXCLUDED_DIRECTORIES = [".git", ".yarn", "node_modules"] as const;
const LOCKFILES = new Set([
  "package-lock.json",
  "npm-shrinkwrap.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  "bun.lock",
  "bun.lockb",
]);
const GENERATED_SEGMENTS = new Set(["dist", "build", "out", "coverage"]);
const OPENER = Buffer.from("<<<<<<<");

const HINTS: Record<UnresolvableReason, string> = {
  lockfile: "Resolve manually or regenerate with the package manager outside this server.",
  generated: "Regenerate this file from its sources outside this server.",
  project_config:
    "Resolve tsconfig files manually: they are JSONC and editing them changes the program the TypeScript gate depends on.",
  binary: "Binary content is not returned; resolve it with other tooling outside this server.",
  unsupported_type: "This file type is not supported; resolve it manually.",
  non_utf8: "The file is not valid UTF-8; resolve it manually.",
  malformed: "The conflict markers are malformed; repair them manually, then rerun the inventory.",
  outside_program:
    "The file is outside the TypeScript program; resolve it manually or include it in the project.",
  outside_template_evidence:
    "No component of the project references this template; resolve it manually.",
  project_unavailable: "The project failed to load; fix the project, then rerun the inventory.",
};

/** Builds the evidence sets from a loaded project. A tsconfig chain that cannot be read degrades to the root config. */
export function inventoryProjectFrom(context: ProjectContext): InventoryProject {
  const canonical = (filePath: string): string => fs.realpathSync(filePath);
  let configFiles: readonly string[];
  try {
    configFiles = createConfigSnapshot(context.tsConfigFilePath).files;
  } catch {
    configFiles = [canonical(context.tsConfigFilePath)];
  }
  return {
    programFiles: new Set(context.project.getSourceFiles().map((f) => canonical(f.getFilePath()))),
    templateFiles: new Set(listTemplateFiles(context).map(canonical)),
    configFiles: new Set(configFiles),
  };
}

function hasOpenerAtLineStart(bytes: Buffer): boolean {
  return bytes.subarray(0, OPENER.length).equals(OPENER) || bytes.includes(`\n${OPENER}`);
}

function pathClass(
  rel: string,
  absolute: string,
  project: InventoryProject | undefined,
): ConflictFileClass {
  const base = path.posix.basename(rel);
  if (LOCKFILES.has(base)) return "lockfile";
  if (
    rel
      .split("/")
      .slice(0, -1)
      .some((segment) => GENERATED_SEGMENTS.has(segment)) ||
    /\.min\.[^/]+$/.test(base) ||
    base.endsWith(".map")
  ) {
    return "generated";
  }
  if (project?.configFiles.has(absolute) === true || /^tsconfig(\..+)?\.json$/.test(base)) {
    return "project_config";
  }
  if (/\.tsx?$/.test(base)) return "typescript";
  if (base.endsWith(".html") || project?.templateFiles.has(absolute) === true) return "template";
  return base.endsWith(".json") ? "json" : "unsupported";
}

const SYNTAX: Partial<Record<ConflictFileClass, ConflictSyntax>> = {
  typescript: "typescript",
  template: "template",
  json: "json",
};
const GATES = {
  typescript: ["typescript_diagnostics", "compiler"],
  template: ["angular_template_check", "advisory"],
  json: ["json_parse", "syntax_only"],
} as const;

function unresolvable(
  file: string,
  cls: ConflictFileClass,
  reason: UnresolvableReason,
  hunkCount: number,
  extra: Pick<InventoryFile, "malformed"> = {},
): InventoryFile {
  return {
    file,
    class: cls,
    resolvable: false,
    gate: null,
    strength: null,
    reason,
    hint: HINTS[reason],
    hunk_count: hunkCount,
    ...extra,
  };
}

/** Reason a class is inventory-only, or undefined when it shows hunks. */
function inventoryOnlyReason(cls: ConflictFileClass): UnresolvableReason | undefined {
  if (cls === "unsupported") return "unsupported_type";
  return cls === "lockfile" || cls === "generated" || cls === "project_config" ? cls : undefined;
}

function describeFile(
  rel: string,
  cls: ConflictFileClass,
  parsed: ConflictParse & { status: "conflicted" | "malformed" },
  project: InventoryProject | undefined,
  absolute: string,
): InventoryFile {
  if (parsed.status === "malformed") {
    return unresolvable(rel, cls, "malformed", 0, {
      malformed: { line: parsed.line, reason: parsed.reason },
    });
  }
  const count = parsed.hunks.length;
  const only = inventoryOnlyReason(cls);
  if (only !== undefined) return unresolvable(rel, cls, only, count);
  if (cls === "json") return resolvableFile(rel, cls, count);
  if (cls !== "typescript" && cls !== "template") {
    return unresolvable(rel, cls, "unsupported_type", count);
  }
  if (project === undefined) return unresolvable(rel, cls, "project_unavailable", count);
  const proven =
    cls === "typescript" ? project.programFiles.has(absolute) : project.templateFiles.has(absolute);
  if (proven) return resolvableFile(rel, cls, count);
  return unresolvable(
    rel,
    cls,
    cls === "typescript" ? "outside_program" : "outside_template_evidence",
    count,
  );
}

function resolvableFile(
  rel: string,
  cls: "typescript" | "template" | "json",
  count: number,
): InventoryFile {
  const [gate, strength] = GATES[cls];
  return { file: rel, class: cls, resolvable: true, gate, strength, hunk_count: count };
}

function compareCodeUnits(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

/**
 * Bounded, read-only walk of `projectRoot` that lists every file with conflict markers. Spawns
 * nothing and never touches `.git`; directories and symlinks that cannot hold evidence are skipped.
 */
export function collectConflictInventory(
  projectRoot: string,
  project: InventoryProject | undefined,
  limits: InventoryLimits = {},
): ConflictInventory {
  const maxEntries = limits.maxEntries ?? MAX_ENTRIES;
  const maxFileBytes = limits.maxFileBytes ?? MAX_FILE_BYTES;
  const root = fs.realpathSync(projectRoot);
  const files: InventoryFile[] = [];
  const hunks: InventoryHunk[] = [];
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  let entries = 0;
  let scanned = 0;
  let truncatedReason: "entry_limit" | "file_size_limit" | undefined;
  const pending = [root];

  const inspect = (absolute: string, rel: string): void => {
    if (fs.lstatSync(absolute).size > maxFileBytes) {
      truncatedReason ??= "file_size_limit";
      return;
    }
    const bytes = fs.readFileSync(absolute);
    scanned += 1;
    if (!hasOpenerAtLineStart(bytes)) return;
    const cls = pathClass(rel, absolute, project);
    if (bytes.subarray(0, BINARY_PROBE_BYTES).includes(0)) {
      files.push(unresolvable(rel, "binary", "binary", 0));
      return;
    }
    let text: string;
    try {
      text = decoder.decode(bytes);
    } catch {
      files.push(unresolvable(rel, cls, "non_utf8", 0));
      return;
    }
    const parsed = parseConflicts(text, rel);
    if (parsed.status === "clean") return;
    const described = describeFile(rel, cls, parsed, project, absolute);
    files.push(described);
    // Only classes with a gate show hunks; inventory-only classes list the file alone.
    if (parsed.status === "conflicted" && SYNTAX[cls] !== undefined) {
      pushHunks(rel, text, parsed.hunks, cls);
    }
  };

  const pushHunks = (
    rel: string,
    text: string,
    found: readonly ConflictHunk[],
    cls: ConflictFileClass,
  ): void => {
    const syntax = SYNTAX[cls] ?? "other";
    for (const hunk of found) {
      hunks.push({ file: rel, hunk, text, ...classifyHunk(text, hunk, syntax) });
    }
  };

  walk: while (pending.length > 0) {
    const dir = pending.pop()!;
    const dirents = fs.readdirSync(dir, { withFileTypes: true });
    dirents.sort((a, b) => compareCodeUnits(a.name, b.name));
    const subdirectories: string[] = [];
    for (const dirent of dirents) {
      entries += 1;
      if (entries > maxEntries) {
        truncatedReason ??= "entry_limit";
        break walk;
      }
      if (dirent.isSymbolicLink()) continue;
      const absolute = path.join(dir, dirent.name);
      if (dirent.isDirectory()) {
        if (!(EXCLUDED_DIRECTORIES as readonly string[]).includes(dirent.name)) {
          subdirectories.push(absolute);
        }
      } else if (dirent.isFile()) {
        inspect(absolute, path.relative(root, absolute).split(path.sep).join("/"));
      }
    }
    pending.push(...subdirectories.reverse());
  }

  files.sort((a, b) => compareCodeUnits(a.file, b.file));
  hunks.sort((a, b) => compareCodeUnits(a.file, b.file) || a.hunk.lineStart - b.hunk.lineStart);
  const scan = {
    files_scanned: scanned,
    truncated: truncatedReason !== undefined,
    ...(truncatedReason === undefined ? {} : { truncated_reason: truncatedReason }),
    excluded_directories: EXCLUDED_DIRECTORIES,
  };
  return { files, hunks, inventory_hash: hashInventory(files, hunks, scan), scan };
}

function hashInventory(
  files: readonly InventoryFile[],
  hunks: readonly InventoryHunk[],
  scan: ConflictInventory["scan"],
): string {
  const digest = createHash("sha256");
  const add = (...parts: readonly (string | number | boolean | undefined)[]): void => {
    digest.update(parts.map((part) => String(part ?? "")).join("\0"));
    digest.update("\n");
  };
  for (const file of files)
    add(file.file, file.class, file.resolvable, file.reason, file.hunk_count);
  for (const { file, hunk } of hunks) add(file, hunk.id);
  add(scan.truncated, scan.truncated_reason, scan.files_scanned);
  return digest.digest("hex");
}

export interface HunkPage {
  readonly hunks: readonly InventoryHunk[];
  readonly total_hunks: number;
  readonly remaining: number;
  readonly has_more: boolean;
  readonly next_offset: number | null;
}

/** Offset pagination over the flattened `(file, line)` hunk order. */
export function pageHunks(inventory: ConflictInventory, offset: number, limit: number): HunkPage {
  const total = inventory.hunks.length;
  const page = inventory.hunks.slice(offset, offset + limit);
  const end = Math.min(total, offset + page.length);
  return {
    hunks: page,
    total_hunks: total,
    remaining: total - end,
    has_more: end < total,
    next_offset: end < total ? end : null,
  };
}
