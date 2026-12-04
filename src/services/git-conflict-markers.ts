import { createHash } from "node:crypto";
import { ts } from "ts-morph";

export type ConflictChoice =
  "current" | "incoming" | "both_current_first" | "both_incoming_first" | "custom";

/** A hunk side: UTF-16 offsets of its content lines (EOLs included) plus the sanitized marker label. */
export interface Side {
  readonly start: number;
  readonly end: number;
  readonly label: string;
}

export interface ConflictHunk {
  readonly id: string;
  /** Offsets of the whole marker block: opener line through closer line, closer EOL included. */
  readonly start: number;
  readonly end: number;
  readonly lineStart: number;
  readonly lineEnd: number;
  readonly markerSize: number;
  readonly eol: "\n" | "\r\n";
  /** `zdiff3` shares the `diff3` grammar and is reported as `diff3`. */
  readonly style: "merge" | "diff3";
  readonly current: Side;
  readonly base?: Side;
  readonly incoming: Side;
}

export type ConflictParse =
  | { status: "clean" }
  | { status: "conflicted"; hunks: readonly ConflictHunk[] }
  | {
      status: "malformed";
      line: number;
      reason: "unclosed" | "nested" | "missing_separator";
    };

export type ConflictSyntax = "typescript" | "json" | "template" | "other";
export type ConflictClassification =
  "identical" | "whitespace_only" | "one_side_equals_base" | "needs_judgment";
export interface HunkClassification {
  readonly classification: ConflictClassification;
  readonly suggestion: "current" | "incoming" | null;
}

const MIN_MARKER_SIZE = 7;
const MAX_LABEL_LENGTH = 80;
const ID_DOMAIN = "ast-conflict-v1";

type MarkerKind = "<" | "|" | "=" | ">";
interface Marker {
  readonly kind: MarkerKind;
  readonly size: number;
  readonly label: string;
}

function sanitizeLabel(raw: string): string {
  const clean = raw.replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, " ").trim();
  let end = Math.min(clean.length, MAX_LABEL_LENGTH);
  const last = clean.charCodeAt(end - 1);
  if (end < clean.length && last >= 0xd800 && last <= 0xdbff) end -= 1;
  return clean.slice(0, end);
}

/** A marker is a run of one marker character, at column 0, then a space or end of line. */
function readMarker(content: string): Marker | undefined {
  const kind = content[0];
  if (kind !== "<" && kind !== "|" && kind !== "=" && kind !== ">") return undefined;
  let size = 1;
  while (content[size] === kind) size += 1;
  if (size < MIN_MARKER_SIZE) return undefined;
  const next = content[size];
  if (next !== undefined && next !== " ") return undefined;
  return { kind, size, label: next === undefined ? "" : sanitizeLabel(content.slice(size + 1)) };
}

function hunkId(file: string, k: number, hunkText: string): string {
  return createHash("sha256")
    .update(`${ID_DOMAIN}\0${file}\0${k}\0${hunkText}`, "utf8")
    .digest("hex")
    .slice(0, 16);
}

interface OpenHunk {
  start: number;
  lineStart: number;
  size: number;
  eol: "\n" | "\r\n";
  currentLabel: string;
  currentStart: number;
  baseLabel?: string;
  baseStart?: number;
  baseMarkerStart?: number;
  incomingLabel?: string;
  incomingStart?: number;
  separatorStart?: number;
}

export function parseConflicts(text: string, file: string): ConflictParse {
  const hunks: ConflictHunk[] = [];
  const seen = new Map<string, number>();
  let open: OpenHunk | undefined;
  let lineNumber = 0;
  let offset = 0;

  while (offset < text.length) {
    lineNumber += 1;
    const newline = text.indexOf("\n", offset);
    const lineEnd = newline === -1 ? text.length : newline + 1;
    const hasCr = newline > offset && text[newline - 1] === "\r";
    const contentEnd = newline === -1 ? text.length : newline - (hasCr ? 1 : 0);
    const bom = offset === 0 && text.charCodeAt(0) === 0xfeff ? 1 : 0;
    const lineStart = offset + bom;
    const marker = readMarker(text.slice(lineStart, contentEnd));
    const here = offset;
    offset = lineEnd;

    if (marker === undefined) continue;
    if (open === undefined) {
      if (marker.kind !== "<") continue;
      open = {
        start: lineStart,
        lineStart: lineNumber,
        size: marker.size,
        eol: hasCr ? "\r\n" : "\n",
        currentLabel: marker.label,
        currentStart: lineEnd,
      };
      continue;
    }
    if (marker.size !== open.size) continue;
    const bad = (reason: "nested" | "missing_separator"): ConflictParse => ({
      status: "malformed",
      line: lineNumber,
      reason,
    });

    if (marker.kind === "<") return bad("nested");
    if (marker.kind === "|") {
      if (open.separatorStart !== undefined || open.baseStart !== undefined) {
        return bad("missing_separator");
      }
      open.baseMarkerStart = here;
      open.baseLabel = marker.label;
      open.baseStart = lineEnd;
      continue;
    }
    if (marker.kind === "=") {
      if (open.separatorStart !== undefined) return bad("nested");
      open.separatorStart = here;
      open.incomingStart = lineEnd;
      open.incomingLabel = "";
      continue;
    }
    const h = open;
    const separatorStart = h.separatorStart;
    if (separatorStart === undefined || h.incomingStart === undefined) {
      return bad("missing_separator");
    }
    const hunkText = text.slice(h.start, lineEnd);
    const k = seen.get(hunkText) ?? 0;
    seen.set(hunkText, k + 1);
    const currentEnd = h.baseMarkerStart ?? separatorStart;
    hunks.push({
      id: hunkId(file, k, hunkText),
      start: h.start,
      end: lineEnd,
      lineStart: h.lineStart,
      lineEnd: lineNumber,
      markerSize: h.size,
      eol: h.eol,
      style: h.baseStart === undefined ? "merge" : "diff3",
      current: { start: h.currentStart, end: currentEnd, label: h.currentLabel },
      ...(h.baseStart === undefined
        ? {}
        : { base: { start: h.baseStart, end: separatorStart, label: h.baseLabel ?? "" } }),
      incoming: { start: h.incomingStart, end: here, label: marker.label },
    });
    open = undefined;
  }
  if (open !== undefined) return { status: "malformed", line: open.lineStart, reason: "unclosed" };
  return hunks.length === 0 ? { status: "clean" } : { status: "conflicted", hunks };
}

function tokens(source: string): string[] {
  const scanner = ts.createScanner(
    ts.ScriptTarget.Latest,
    true,
    ts.LanguageVariant.Standard,
    source,
  );
  const out: string[] = [];
  for (let kind = scanner.scan(); kind !== ts.SyntaxKind.EndOfFileToken; kind = scanner.scan()) {
    out.push(`${kind}:${scanner.getTokenText()}`);
  }
  return out;
}

function sameTokens(a: string, b: string): boolean {
  const left = tokens(a);
  const right = tokens(b);
  return left.length === right.length && left.every((token, i) => token === right[i]);
}

/** Classifies a hunk; suggestions are advisory and never applied automatically. */
export function classifyHunk(
  text: string,
  hunk: ConflictHunk,
  syntax: ConflictSyntax,
): HunkClassification {
  const current = text.slice(hunk.current.start, hunk.current.end);
  const incoming = text.slice(hunk.incoming.start, hunk.incoming.end);
  if (current === incoming) return { classification: "identical", suggestion: "current" };
  if (hunk.base !== undefined) {
    const base = text.slice(hunk.base.start, hunk.base.end);
    if (current === base) return { classification: "one_side_equals_base", suggestion: "incoming" };
    if (incoming === base) return { classification: "one_side_equals_base", suggestion: "current" };
  }
  if ((syntax === "typescript" || syntax === "json") && sameTokens(current, incoming)) {
    return { classification: "whitespace_only", suggestion: null };
  }
  return { classification: "needs_judgment", suggestion: null };
}

export type HunkPick =
  | { readonly choice: Exclude<ConflictChoice, "custom"> }
  | { readonly choice: "custom"; readonly text: string };

export type ConflictResolutionErrorCode =
  "confinement_violation" | "marker_in_replacement" | "residual_conflict";

export class ConflictResolutionError extends Error {
  constructor(
    readonly code: ConflictResolutionErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ConflictResolutionError";
  }
}

function hasMarkerLine(text: string, size: number): boolean {
  return text.split("\n").some((line) => {
    const marker = readMarker(line);
    return marker !== undefined && marker.size >= size;
  });
}

function customReplacement(hunk: ConflictHunk, raw: string): string {
  if (raw === "") return "";
  const normalized = raw.replace(/\r\n?|\n/g, "\n");
  if (hasMarkerLine(normalized, hunk.markerSize)) {
    throw new ConflictResolutionError(
      "marker_in_replacement",
      `Custom text for hunk ${hunk.id} contains a conflict marker line.`,
    );
  }
  const body = normalized.endsWith("\n") ? normalized : `${normalized}\n`;
  return hunk.eol === "\n" ? body : body.replace(/\n/g, hunk.eol);
}

/** The text one hunk's marker block is replaced with. */
export function hunkReplacement(text: string, hunk: ConflictHunk, pick: HunkPick): string {
  const current = text.slice(hunk.current.start, hunk.current.end);
  const incoming = text.slice(hunk.incoming.start, hunk.incoming.end);
  switch (pick.choice) {
    case "current":
      return current;
    case "incoming":
      return incoming;
    case "both_current_first":
      return current + incoming;
    case "both_incoming_first":
      return incoming + current;
    case "custom":
      return customReplacement(hunk, pick.text);
  }
}

interface Spliced {
  readonly result: string;
  /** Output ranges holding the replacements, in order. */
  readonly regions: readonly (readonly [number, number])[];
}

function splice(
  text: string,
  hunks: readonly ConflictHunk[],
  picks: ReadonlyMap<string, HunkPick>,
): Spliced {
  const ordered = [...hunks].sort((a, b) => a.start - b.start);
  const regions: (readonly [number, number])[] = [];
  let result = "";
  let cursor = 0;
  for (const hunk of ordered) {
    const pick = picks.get(hunk.id);
    const replacement =
      pick === undefined ? text.slice(hunk.start, hunk.end) : hunkReplacement(text, hunk, pick);
    result += text.slice(cursor, hunk.start);
    regions.push([result.length, result.length + replacement.length]);
    result += replacement;
    cursor = hunk.end;
  }
  return { result: result + text.slice(cursor), regions };
}

/** The bytes outside the real marker blocks must survive the splice untouched. */
function assertConfined(text: string, { result, regions }: Spliced): void {
  const authority = parseConflicts(text, "");
  const blocks = authority.status === "conflicted" ? authority.hunks : [];
  const violation = (): never => {
    throw new ConflictResolutionError(
      "confinement_violation",
      "The resolution would change bytes outside the conflict hunks.",
    );
  };
  if (blocks.length !== regions.length) return violation();
  let originalCursor = 0;
  let resultCursor = 0;
  blocks.forEach((block, i) => {
    const gap = text.slice(originalCursor, block.start);
    if (result.slice(resultCursor, regions[i]![0]) !== gap) violation();
    originalCursor = block.end;
    resultCursor = regions[i]![1];
  });
  if (result.slice(resultCursor) !== text.slice(originalCursor)) violation();
}

/**
 * Resolves every hunk that has a pick by splicing, then verifies the result: no conflict
 * marker remains and nothing outside the real marker blocks changed.
 */
export function resolveHunks(
  text: string,
  hunks: readonly ConflictHunk[],
  picks: ReadonlyMap<string, HunkPick>,
): string {
  const spliced = splice(text, hunks, picks);
  if (parseConflicts(spliced.result, "").status !== "clean") {
    throw new ConflictResolutionError(
      "residual_conflict",
      "Conflict markers remain after resolution.",
    );
  }
  assertConfined(text, spliced);
  return spliced.result;
}
