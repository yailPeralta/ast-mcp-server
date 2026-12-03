import fs from "node:fs";
import path from "node:path";

export type RepositoryOperation =
  | "merge"
  | "rebase"
  | "am"
  | "cherry_pick"
  | "revert"
  | "ambiguous"
  | "none_detected"
  | "no_repository";

export type CurrentRoleMeaning = "branch_head" | "rebase_onto" | "head" | "unverified";
export type IncomingRoleMeaning =
  | "merged_branch"
  | "replayed_commit"
  | "applied_patch"
  | "picked_commit"
  | "reverted_commit_inverse"
  | "unverified";

export interface RepositoryState {
  readonly operation: RepositoryOperation;
  /** Meanings only. The positional `current`/`incoming` labels never come from here. */
  readonly roles: { readonly current: CurrentRoleMeaning; readonly incoming: IncomingRoleMeaning };
}

/** Hard cap on how much of a `.git` pointer file is read. */
const STATE_READ_CAP = 4096;

const UNVERIFIED = { current: "unverified", incoming: "unverified" } as const;

const ROLES: Record<string, RepositoryState["roles"]> = {
  merge: { current: "branch_head", incoming: "merged_branch" },
  rebase: { current: "rebase_onto", incoming: "replayed_commit" },
  am: { current: "head", incoming: "applied_patch" },
  cherry_pick: { current: "head", incoming: "picked_commit" },
  revert: { current: "head", incoming: "reverted_commit_inverse" },
};

function kindOf(target: string): "file" | "directory" | undefined {
  try {
    const stat = fs.lstatSync(target);
    if (stat.isDirectory()) return "directory";
    return stat.isFile() ? "file" : undefined;
  } catch {
    return undefined;
  }
}

/** Reads at most the first 4 KiB of a pointer file. */
function readCapped(target: string): string | undefined {
  let fd: number | undefined;
  try {
    fd = fs.openSync(target, "r");
    const buffer = Buffer.alloc(STATE_READ_CAP);
    const bytes = fs.readSync(fd, buffer, 0, STATE_READ_CAP, 0);
    return buffer.subarray(0, bytes).toString("utf8");
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/** A `.git` file (`gitdir: <path>`) is followed once; the target must be a directory. */
function resolveGitDirFile(gitFile: string): string | undefined {
  const text = readCapped(gitFile);
  if (text === undefined) return undefined;
  // A first line that fills the whole cap was truncated, so it cannot name a path reliably.
  if (text.length >= STATE_READ_CAP && !text.includes("\n")) return undefined;
  const line = /^gitdir: (.+?)\r?$/m.exec(text)?.[1];
  if (line === undefined) return undefined;
  const target = path.resolve(path.dirname(gitFile), line);
  return kindOf(target) === "directory" ? target : undefined;
}

function discoverGitDir(projectRoot: string): string | undefined {
  let dir = path.resolve(projectRoot);
  for (;;) {
    const candidate = path.join(dir, ".git");
    const kind = kindOf(candidate);
    if (kind === "directory") return candidate;
    if (kind === "file") return resolveGitDirFile(candidate);
    const parent = path.dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/**
 * Reads the in-progress operation from fixed `.git` state names only. Several state markers, or a
 * `rebase-apply/` that names neither `rebasing` nor `applying`, is `ambiguous`: no precedence is guessed.
 */
export function readRepositoryState(projectRoot: string): RepositoryState {
  const gitDir = discoverGitDir(projectRoot);
  if (gitDir === undefined) return { operation: "no_repository", roles: UNVERIFIED };
  const found: string[] = [];
  let ambiguous = false;
  if (kindOf(path.join(gitDir, "rebase-merge")) === "directory") found.push("rebase");
  if (kindOf(path.join(gitDir, "rebase-apply")) === "directory") {
    const rebasing = kindOf(path.join(gitDir, "rebase-apply", "rebasing")) !== undefined;
    const applying = kindOf(path.join(gitDir, "rebase-apply", "applying")) !== undefined;
    if (rebasing === applying) ambiguous = true;
    else found.push(rebasing ? "rebase" : "am");
  }
  const heads: [string, string][] = [
    ["MERGE_HEAD", "merge"],
    ["CHERRY_PICK_HEAD", "cherry_pick"],
    ["REVERT_HEAD", "revert"],
  ];
  for (const [name, operation] of heads) {
    if (kindOf(path.join(gitDir, name)) === "file") found.push(operation);
  }
  const operation = found[0];
  if (ambiguous || found.length > 1 || operation === undefined) {
    return {
      operation: ambiguous || found.length > 1 ? "ambiguous" : "none_detected",
      roles: UNVERIFIED,
    };
  }
  return { operation: operation as RepositoryOperation, roles: ROLES[operation]! };
}
