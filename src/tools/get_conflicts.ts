import path from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  collectConflictInventory,
  inventoryProjectFrom,
  pageHunks,
  type InventoryHunk,
  type InventoryProject,
} from "../services/git-conflict-inventory.js";
import type { Side } from "../services/git-conflict-markers.js";
import { readRepositoryState } from "../services/git-conflict-state.js";
import { resolveTsConfigPath, withProject } from "../services/project.js";
import { PublicOperationalError } from "../services/public-errors.js";
import { createRequestContext, isCooperativeInterruption } from "../services/request-context.js";
import { createToolErrorContext, errorResult, structuredResult } from "./result.js";

const TOOL_NAME = "ast_get_conflicts";
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;
const DEFAULT_CONTEXT_LINES = 2;
const MAX_CONTEXT_LINES = 20;
const DEFAULT_SIDE_LINES = 40;
const MAX_SIDE_LINES = 400;
const SIDE_BYTE_CAP = 8 * 1024;
const MAX_FILES = 500;

const LIMITATIONS = [
  "modify_delete_conflicts_not_detected",
  "binary_conflicts_without_markers_not_detected",
  "conflicts_without_markers_not_detected",
] as const;

const InputSchema = z
  .object({
    project_root: z
      .string()
      .describe("Absolute project directory containing tsconfig.json, or the config path."),
    offset: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).default(0),
    limit: z.number().int().min(1).max(MAX_LIMIT).default(DEFAULT_LIMIT),
    context_lines: z.number().int().min(0).max(MAX_CONTEXT_LINES).default(DEFAULT_CONTEXT_LINES),
    max_side_lines: z.number().int().min(1).max(MAX_SIDE_LINES).default(DEFAULT_SIDE_LINES),
  })
  .strict();

const SideSchema = z.object({
  text: z.string(),
  lines: z.number().int().min(0),
  omitted_lines: z.number().int().min(0),
});

const FileSchema = z.object({
  file: z.string(),
  class: z.enum([
    "typescript",
    "template",
    "json",
    "lockfile",
    "generated",
    "project_config",
    "binary",
    "unsupported",
  ]),
  resolvable: z.boolean(),
  gate: z.enum(["typescript_diagnostics", "angular_template_check", "json_parse"]).nullable(),
  strength: z.enum(["compiler", "advisory", "syntax_only"]).nullable(),
  reason: z.string().optional(),
  hint: z.string().optional(),
  malformed: z.object({ line: z.number().int(), reason: z.string() }).optional(),
  hunk_count: z.number().int().min(0),
});

const HunkSchema = z.object({
  hunk_id: z.string(),
  file: z.string(),
  line_start: z.number().int(),
  line_end: z.number().int(),
  style: z.enum(["merge", "diff3"]),
  labels: z.object({
    current: z.string(),
    base: z.string().optional(),
    incoming: z.string(),
  }),
  current: SideSchema,
  base: SideSchema.optional(),
  incoming: SideSchema,
  context_before: z.string(),
  context_after: z.string(),
  classification: z.enum([
    "identical",
    "whitespace_only",
    "one_side_equals_base",
    "needs_judgment",
  ]),
  suggestion: z.enum(["current", "incoming"]).nullable(),
});

const OutputSchema = z.object({
  repository: z.object({
    operation: z.enum([
      "merge",
      "rebase",
      "am",
      "cherry_pick",
      "revert",
      "ambiguous",
      "none_detected",
      "no_repository",
    ]),
    roles: z.object({ current: z.string(), incoming: z.string() }),
  }),
  coverage: z.literal("markers_only"),
  limitations: z.tuple([
    z.literal(LIMITATIONS[0]),
    z.literal(LIMITATIONS[1]),
    z.literal(LIMITATIONS[2]),
  ]),
  files: z.array(FileSchema).max(MAX_FILES),
  files_truncated: z.boolean(),
  hunks: z.array(HunkSchema),
  inventory_hash: z.string(),
  page: z.object({
    offset: z.number().int().min(0),
    limit: z.number().int().min(1),
    total_hunks: z.number().int().min(0),
    remaining: z.number().int().min(0),
    has_more: z.boolean(),
    next_offset: z.number().int().min(0).nullable(),
  }),
  scan: z.object({
    files_scanned: z.number().int().min(0),
    truncated: z.boolean(),
    truncated_reason: z.enum(["entry_limit", "file_size_limit"]).optional(),
    excluded_directories: z.array(z.string()),
  }),
});

function splitLines(text: string): string[] {
  return text.length === 0 ? [] : (text.match(/[^\n]*\n|[^\n]+$/g) ?? []);
}

/** Keeps whole lines from the front, bounded by a line count and the byte cap. */
function takeLines(lines: readonly string[], maxLines: number): string[] {
  const kept: string[] = [];
  let bytes = 0;
  for (const line of lines.slice(0, maxLines)) {
    bytes += Buffer.byteLength(line);
    if (bytes > SIDE_BYTE_CAP) break;
    kept.push(line);
  }
  return kept;
}

function viewSide(text: string, side: Side, maxLines: number) {
  const lines = splitLines(text.slice(side.start, side.end));
  const kept = takeLines(lines, maxLines);
  return { text: kept.join(""), lines: lines.length, omitted_lines: lines.length - kept.length };
}

function contextBefore(text: string, offset: number, count: number): string {
  let start = offset;
  for (let seen = 0; seen < count && start > 0; seen += 1) {
    start = start < 2 ? 0 : text.lastIndexOf("\n", start - 2) + 1;
  }
  return takeLines(splitLines(text.slice(start, offset)).reverse(), count)
    .reverse()
    .join("");
}

function contextAfter(text: string, offset: number, count: number): string {
  let end = offset;
  for (let seen = 0; seen < count && end < text.length; seen += 1) {
    const next = text.indexOf("\n", end);
    end = next === -1 ? text.length : next + 1;
  }
  return takeLines(splitLines(text.slice(offset, end)), count).join("");
}

function viewHunk(item: InventoryHunk, contextLines: number, maxSideLines: number) {
  const { hunk, text } = item;
  return {
    hunk_id: hunk.id,
    file: item.file,
    line_start: hunk.lineStart,
    line_end: hunk.lineEnd,
    style: hunk.style,
    labels: {
      current: hunk.current.label,
      ...(hunk.base === undefined ? {} : { base: hunk.base.label }),
      incoming: hunk.incoming.label,
    },
    current: viewSide(text, hunk.current, maxSideLines),
    ...(hunk.base === undefined ? {} : { base: viewSide(text, hunk.base, maxSideLines) }),
    incoming: viewSide(text, hunk.incoming, maxSideLines),
    context_before: contextBefore(text, hunk.start, contextLines),
    context_after: contextAfter(text, hunk.end, contextLines),
    classification: item.classification,
    suggestion: item.suggestion,
  };
}

/** A load failure is any plain error; public, queue and cancellation errors keep their own codes. */
function isProjectLoadFailure(error: unknown): boolean {
  return (
    !PublicOperationalError.is(error) &&
    !isCooperativeInterruption(error) &&
    typeof (error as { code?: unknown } | null)?.code !== "string"
  );
}

export function registerGetConflicts(server: McpServer): void {
  server.registerTool(
    TOOL_NAME,
    {
      title: "List git conflict hunks by filesystem inspection",
      description:
        "Read-only inventory of git conflict markers found by inspecting files, with each hunk labelled by marker position (current, then incoming). Coverage is markers_only: modify/delete conflicts, binary conflicts and conflicts without markers can be missed, and an empty list is not proof of no conflicts. zdiff3 hunks are reported as style diff3. Never runs git, reads the index or writes files.",
      inputSchema: InputSchema,
      outputSchema: OutputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ project_root, offset, limit, context_lines, max_side_lines }, extra) => {
      const requestContext = createRequestContext(extra.signal);
      try {
        const tsConfigPath = resolveTsConfigPath(project_root);
        let root = path.dirname(tsConfigPath);
        let project: InventoryProject | undefined;
        try {
          const loaded = await withProject(
            project_root,
            (context) => ({ root: context.projectRoot, project: inventoryProjectFrom(context) }),
            requestContext,
          );
          root = loaded.root;
          project = loaded.project;
        } catch (error) {
          if (!isProjectLoadFailure(error)) throw error;
        }
        requestContext.checkpoint();
        const inventory = collectConflictInventory(root, project);
        const { hunks, ...page } = pageHunks(inventory, offset, limit);
        const result = {
          repository: readRepositoryState(root),
          coverage: "markers_only" as const,
          limitations: LIMITATIONS,
          files: inventory.files.slice(0, MAX_FILES),
          files_truncated: inventory.files.length > MAX_FILES,
          hunks: hunks.map((item) => viewHunk(item, context_lines, max_side_lines)),
          inventory_hash: inventory.inventory_hash,
          page: { offset, limit, ...page },
          scan: inventory.scan,
        };
        return structuredResult(OutputSchema.parse(result));
      } catch (error) {
        return errorResult(error, createToolErrorContext(TOOL_NAME, project_root));
      }
    },
  );
}

// prettier-ignore
export const toolDescriptor = Object.freeze({ name: TOOL_NAME, register: registerGetConflicts, compatibility: "optional", effect: "read", batch: "read", directOutputFormats: Object.freeze(["json"] as const) }) satisfies import("./catalog.js").ToolDescriptor<typeof TOOL_NAME>;
