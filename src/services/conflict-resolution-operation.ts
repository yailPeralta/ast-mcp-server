import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { ts } from "ts-morph";
import { templatesOwnedBy } from "./angular-templates.js";
import {
  collectConflictInventory,
  inventoryProjectFrom,
  type ConflictInventory,
  type InventoryFile,
  type InventoryProject,
} from "./git-conflict-inventory.js";
import {
  ConflictResolutionError,
  hunkReplacement,
  parseConflicts,
  resolveHunks,
  type ConflictChoice,
  type HunkPick,
} from "./git-conflict-markers.js";
import { createPlan, type AuxiliaryEdit, type PreparedOperation } from "./operations.js";
import type { ProjectContext } from "./project.js";
import { PublicOperationalError } from "./public-errors.js";
import { NO_REQUEST_CONTEXT, type RequestContext } from "./request-context.js";
import { hashBytes } from "./workspace.js";

export type ResolvableFileClass = "typescript" | "template" | "json";
export type GateName =
  "typescript_diagnostics" | "angular_template_check" | "json_parse" | "byte_confinement";
export type GateStrength = "compiler" | "advisory" | "syntax_only" | "structural";
export interface GateCheck {
  readonly gate: GateName;
  readonly strength: GateStrength;
}

const PRIMARY_CHECK: Readonly<Record<ResolvableFileClass, GateCheck>> = {
  typescript: { gate: "typescript_diagnostics", strength: "compiler" },
  template: { gate: "angular_template_check", strength: "advisory" },
  json: { gate: "json_parse", strength: "syntax_only" },
};

const CONFINEMENT_CHECK: GateCheck = { gate: "byte_confinement", strength: "structural" };

/** The checks reported for a resolved file, strongest first; confinement always runs. */
export function checksForFileClass(fileClass: ResolvableFileClass): readonly GateCheck[] {
  return [PRIMARY_CHECK[fileClass], CONFINEMENT_CHECK];
}

function blockedPlan(detail: string): PublicOperationalError {
  return new PublicOperationalError("MUTATION_BLOCKED", `The operation is blocked: ${detail}`);
}

function blocked(file: string, reason: string): PublicOperationalError {
  return blockedPlan(`${file} ${reason}`);
}

function propertyName(name: ts.PropertyName): string | undefined {
  return ts.isStringLiteral(name) || ts.isIdentifier(name) ? name.text : undefined;
}

function findDuplicateKey(node: ts.Node): string | undefined {
  if (ts.isObjectLiteralExpression(node)) {
    const seen = new Set<string>();
    for (const property of node.properties) {
      const key = ts.isPropertyAssignment(property) ? propertyName(property.name) : undefined;
      if (key === undefined) continue;
      if (seen.has(key)) return key;
      seen.add(key);
    }
  }
  return ts.forEachChild(node, findDuplicateKey);
}

/**
 * Strict JSON gate: the text must parse and no object may repeat a key. `JSON.parse` alone
 * accepts duplicate keys and keeps the last one, which silently drops a side of the merge.
 */
export function assertStrictJson(text: string, file: string): void {
  try {
    JSON.parse(text);
  } catch {
    throw blocked(file, "is not valid JSON after resolution.");
  }
  const duplicate = findDuplicateKey(ts.parseJsonText(file, text));
  if (duplicate !== undefined)
    throw blocked(file, `has a duplicate key "${duplicate}" after resolution.`);
}

export interface ConflictResolution {
  readonly hunk_id: string;
  readonly choice: ConflictChoice;
  /** Replacement text; required for `custom` and forbidden for every other choice. */
  readonly text?: string;
}

export interface ResolvedFileReport {
  readonly file: string;
  readonly hunks_resolved: number;
  readonly checks: readonly GateCheck[];
}

export interface PreparedConflictResolution {
  readonly operation: PreparedOperation;
  readonly resolution: { readonly files: readonly ResolvedFileReport[] };
}

const MAX_RESOLUTIONS = 2000;
const MAX_TEXT_BYTES = 64 * 1024;
const MAX_TOTAL_TEXT_BYTES = 1024 * 1024;
const MAX_NAMED_HUNKS = 10;
const HUNK_ID = /^[0-9a-f]{16}$/;

function invalidInput(detail: string): PublicOperationalError {
  return new PublicOperationalError("INVALID_INPUT", `The request is invalid: ${detail}`);
}

function staleWorkspace(detail: string): PublicOperationalError {
  return new PublicOperationalError("STALE_WORKSPACE", `The workspace changed: ${detail}`);
}

function toPick(resolution: ConflictResolution): HunkPick {
  const { choice, text, hunk_id: id } = resolution;
  if (choice !== "custom") {
    if (text !== undefined) throw invalidInput(`hunk ${id} sets text without the custom choice.`);
    return { choice };
  }
  if (typeof text !== "string") throw invalidInput(`hunk ${id} uses custom without text.`);
  return { choice, text };
}

/** Pure request validation: it runs before the project lock and reads nothing. */
function validateRequest(resolutions: readonly ConflictResolution[]): Map<string, HunkPick> {
  if (resolutions.length < 1 || resolutions.length > MAX_RESOLUTIONS) {
    throw invalidInput(`provide between 1 and ${MAX_RESOLUTIONS} resolutions.`);
  }
  const picks = new Map<string, HunkPick>();
  let totalBytes = 0;
  for (const resolution of resolutions) {
    const id = resolution.hunk_id;
    if (!HUNK_ID.test(id)) throw invalidInput(`"${id}" is not a hunk id.`);
    if (picks.has(id)) throw invalidInput(`hunk ${id} has more than one resolution.`);
    const pick = toPick(resolution);
    const bytes = pick.choice === "custom" ? Buffer.byteLength(pick.text, "utf8") : 0;
    totalBytes += bytes;
    if (bytes > MAX_TEXT_BYTES || totalBytes > MAX_TOTAL_TEXT_BYTES) {
      throw invalidInput("custom text exceeds 64 KiB per hunk or 1 MiB in total.");
    }
    picks.set(id, pick);
  }
  return picks;
}

type ResolvableClass = "typescript" | "template" | "json";

interface ResolveTarget {
  readonly file: string;
  readonly absolutePath: string;
  readonly fileClass: ResolvableClass;
  /** Program sources are replaced in the compiler program; the rest go through auxiliary edits. */
  readonly program: boolean;
  readonly hunkIds: ReadonlySet<string>;
}

function isResolvable(file: InventoryFile): file is InventoryFile & { class: ResolvableClass } {
  return (
    file.resolvable &&
    (file.class === "typescript" || file.class === "template" || file.class === "json")
  );
}

function assertWalkIsUsable(
  inventory: ConflictInventory,
  evidence: InventoryProject,
  root: string,
): void {
  if (inventory.scan.truncated) {
    throw new PublicOperationalError(
      "INCOMPLETE_EVIDENCE",
      "The conflict walk hit a bound, so complete coverage cannot be proven.",
    );
  }
  if (inventory.files.length === 0) {
    throw new PublicOperationalError("NOT_FOUND", "No file with conflict markers was found.");
  }
  // An unresolved program file would degrade imports to any and hide errors in the resolved files.
  const malformed = inventory.files.find(
    (file) =>
      file.malformed !== undefined &&
      file.class === "typescript" &&
      evidence.programFiles.has(path.join(root, file.file)),
  );
  if (malformed !== undefined) {
    throw blocked(malformed.file, "is a program file with malformed conflict markers.");
  }
}

/** Ids of hunks in listed files the inventory withholds (lockfile, tsconfig, generated, ...). */
function withheldHunkIds(inventory: ConflictInventory, root: string): ReadonlySet<string> {
  const shown = new Set(inventory.hunks.map((hunk) => hunk.file));
  const ids = new Set<string>();
  for (const file of inventory.files) {
    if (file.resolvable || shown.has(file.file) || file.hunk_count === 0) continue;
    const parsed = parseConflicts(readFileSync(path.join(root, file.file), "utf8"), file.file);
    if (parsed.status === "conflicted") parsed.hunks.forEach((hunk) => ids.add(hunk.id));
  }
  return ids;
}

function assertPicksTargetResolvableHunks(
  inventory: ConflictInventory,
  picks: ReadonlyMap<string, HunkPick>,
  root: string,
): void {
  const resolvable = new Set(inventory.files.filter((f) => f.resolvable).map((f) => f.file));
  const hunkFile = new Map(inventory.hunks.map((hunk) => [hunk.hunk.id, hunk.file]));
  let withheld: ReadonlySet<string> | undefined;
  for (const id of picks.keys()) {
    const file = hunkFile.get(id);
    if (file !== undefined && resolvable.has(file)) continue;
    withheld ??= withheldHunkIds(inventory, root);
    if (file !== undefined || withheld.has(id)) {
      throw invalidInput(`hunk ${id} belongs to a file that cannot be resolved by this tool.`);
    }
    throw staleWorkspace(`hunk ${id} is unknown or no longer matches the file.`);
  }
}

function assertCoverage(inventory: ConflictInventory, picks: ReadonlyMap<string, HunkPick>): void {
  const resolvable = new Set(inventory.files.filter((f) => f.resolvable).map((f) => f.file));
  const missing = inventory.hunks.filter(
    (entry) => resolvable.has(entry.file) && !picks.has(entry.hunk.id),
  );
  if (missing.length === 0) return;
  const named = missing
    .slice(0, MAX_NAMED_HUNKS)
    .map((entry) => `${entry.file}:${entry.hunk.lineStart} (${entry.hunk.id})`);
  const more = missing.length > named.length ? `, and ${missing.length - named.length} more` : "";
  throw blockedPlan(
    `${missing.length} conflict hunk(s) have no resolution: ${named.join(", ")}${more}.`,
  );
}

function targetsFrom(
  inventory: ConflictInventory,
  evidence: InventoryProject,
  root: string,
): ResolveTarget[] {
  return inventory.files.filter(isResolvable).map((file) => {
    const absolutePath = path.join(root, file.file);
    return {
      file: file.file,
      absolutePath,
      fileClass: file.class,
      program: evidence.programFiles.has(absolutePath),
      hunkIds: new Set(
        inventory.hunks.filter((entry) => entry.file === file.file).map((entry) => entry.hunk.id),
      ),
    };
  });
}

interface ResolvedText {
  readonly updated: string;
  readonly edits: readonly { start: number; end: number; newText: string }[];
}

/** Re-derives the hunks from the bytes read inside the lock and resolves them with all gates. */
function resolveTarget(
  target: ResolveTarget,
  text: string,
  picks: ReadonlyMap<string, HunkPick>,
): ResolvedText {
  const parsed = parseConflicts(text, target.file);
  const hunks = parsed.status === "conflicted" ? parsed.hunks : [];
  if (hunks.length !== target.hunkIds.size || hunks.some((hunk) => !target.hunkIds.has(hunk.id))) {
    throw staleWorkspace(`${target.file} changed after the conflict walk.`);
  }
  let updated: string;
  try {
    updated = resolveHunks(text, hunks, picks);
  } catch (error) {
    if (error instanceof ConflictResolutionError) throw blocked(target.file, error.message);
    throw error;
  }
  if (target.fileClass === "json") assertStrictJson(updated, target.file);
  return {
    updated,
    edits: hunks.map((hunk) => ({
      start: hunk.start,
      end: hunk.end,
      newText: hunkReplacement(text, hunk, picks.get(hunk.id)!),
    })),
  };
}

async function auxiliaryEditsFor(
  target: ResolveTarget,
  picks: ReadonlyMap<string, HunkPick>,
): Promise<AuxiliaryEdit[]> {
  const bytes = await readFile(target.absolutePath);
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  const expectedHash = hashBytes(bytes);
  return resolveTarget(target, text, picks).edits.map((edit) => ({
    absolutePath: target.absolutePath,
    expectedHash,
    ...edit,
  }));
}

function replaceProgramFile(
  context: ProjectContext,
  target: ResolveTarget,
  picks: ReadonlyMap<string, HunkPick>,
): void {
  const text = context.project.getSourceFileOrThrow(target.absolutePath).getFullText();
  context.project.createSourceFile(
    target.absolutePath,
    resolveTarget(target, text, picks).updated,
    {
      overwrite: true,
    },
  );
}

/**
 * Prepares one workspace-wide plan that resolves every hunk of every resolvable conflicted file.
 * Nothing is written, git is never run and the index is never read.
 */
export async function prepareResolveConflicts(
  args: {
    projectRoot: string;
    resolutions: readonly ConflictResolution[];
    allowNewErrors?: boolean;
    blockOnTemplateErrors?: boolean;
  },
  requestContext: RequestContext = NO_REQUEST_CONTEXT,
): Promise<PreparedConflictResolution> {
  requestContext.checkpoint();
  const picks = validateRequest(args.resolutions);
  let targets: readonly ResolveTarget[] = [];

  const operation = await createPlan(
    args.projectRoot,
    "resolve_conflicts",
    args.allowNewErrors ?? false,
    async (context, rc) => {
      const edits: AuxiliaryEdit[] = [];
      const editedPrograms: string[] = [];
      for (const target of targets) {
        rc.checkpoint();
        if (target.program) {
          replaceProgramFile(context, target, picks);
          editedPrograms.push(target.absolutePath);
        } else {
          edits.push(...(await auxiliaryEditsFor(target, picks)));
        }
      }
      const edited = targets.filter((t) => t.fileClass === "template").map((t) => t.absolutePath);
      return {
        referenceCount: picks.size,
        auxiliaryEdits: edits,
        templateScope: [...new Set([...edited, ...templatesOwnedBy(editedPrograms, context)])],
      };
    },
    requestContext,
    {
      blockOnTemplateErrors: args.blockOnTemplateErrors,
      // One walk, inside the lock: it decides coverage and names the JSON files to pin.
      pinFiles: (context, rc) => {
        const evidence = inventoryProjectFrom(context);
        const inventory = collectConflictInventory(context.projectRoot, evidence);
        rc.checkpoint();
        assertWalkIsUsable(inventory, evidence, context.projectRoot);
        assertPicksTargetResolvableHunks(inventory, picks, context.projectRoot);
        assertCoverage(inventory, picks);
        targets = targetsFrom(inventory, evidence, context.projectRoot);
        return targets
          .filter((target) => !target.program && target.fileClass === "json")
          .map((target) => target.absolutePath);
      },
    },
  );
  return {
    operation,
    resolution: {
      files: targets.map((target) => ({
        file: target.file,
        hunks_resolved: target.hunkIds.size,
        checks: checksForFileClass(target.fileClass),
      })),
    },
  };
}
