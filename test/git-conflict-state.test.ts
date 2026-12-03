import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readRepositoryState } from "../src/services/git-conflict-state.js";

let root: string;

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "conflict-state-")));
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

function gitDir(...state: string[]): string {
  const dir = path.join(root, ".git");
  fs.mkdirSync(dir, { recursive: true });
  for (const entry of state) {
    const target = path.join(dir, entry);
    if (entry.endsWith("/")) fs.mkdirSync(target, { recursive: true });
    else {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, "abc\n");
    }
  }
  return dir;
}

describe("readRepositoryState operations and roles", () => {
  it.each([
    [["MERGE_HEAD"], "merge", "branch_head", "merged_branch"],
    [["rebase-merge/"], "rebase", "rebase_onto", "replayed_commit"],
    [["rebase-apply/rebasing"], "rebase", "rebase_onto", "replayed_commit"],
    [["rebase-apply/applying"], "am", "head", "applied_patch"],
    [["CHERRY_PICK_HEAD"], "cherry_pick", "head", "picked_commit"],
    [["REVERT_HEAD"], "revert", "head", "reverted_commit_inverse"],
  ])("%j gives %s", (state, operation, current, incoming) => {
    gitDir(...state);
    expect(readRepositoryState(root)).toEqual({ operation, roles: { current, incoming } });
  });

  it("reports several state files as ambiguous with unverified roles", () => {
    gitDir("MERGE_HEAD", "CHERRY_PICK_HEAD");
    expect(readRepositoryState(root)).toEqual({
      operation: "ambiguous",
      roles: { current: "unverified", incoming: "unverified" },
    });
  });

  it("reports rebase-apply without rebasing or applying as ambiguous", () => {
    gitDir("rebase-apply/");
    expect(readRepositoryState(root).operation).toBe("ambiguous");
  });

  it("reports none_detected for a repository without state files", () => {
    gitDir();
    expect(readRepositoryState(root)).toEqual({
      operation: "none_detected",
      roles: { current: "unverified", incoming: "unverified" },
    });
  });
});

describe("readRepositoryState discovery", () => {
  it("walks up from a nested project root", () => {
    gitDir("MERGE_HEAD");
    const nested = path.join(root, "packages", "app");
    fs.mkdirSync(nested, { recursive: true });
    expect(readRepositoryState(nested).operation).toBe("merge");
  });

  it("reports no_repository without a .git", () => {
    expect(readRepositoryState(root)).toEqual({
      operation: "no_repository",
      roles: { current: "unverified", incoming: "unverified" },
    });
  });

  it("follows a relative gitdir file once", () => {
    const real = path.join(root, "store", "wt");
    fs.mkdirSync(real, { recursive: true });
    fs.writeFileSync(path.join(real, "REVERT_HEAD"), "x");
    const work = path.join(root, "work");
    fs.mkdirSync(work);
    fs.writeFileSync(path.join(work, ".git"), "gitdir: ../store/wt\n");
    expect(readRepositoryState(work).operation).toBe("revert");
  });

  it("follows an absolute gitdir file, and not a chain of gitdir files", () => {
    const real = path.join(root, "store");
    fs.mkdirSync(real);
    fs.writeFileSync(path.join(real, "CHERRY_PICK_HEAD"), "x");
    const work = path.join(root, "work");
    fs.mkdirSync(work);
    fs.writeFileSync(path.join(work, ".git"), `gitdir: ${real}\n`);
    expect(readRepositoryState(work).operation).toBe("cherry_pick");

    const hop = path.join(root, "hop");
    fs.writeFileSync(hop, "gitdir: " + real + "\n");
    fs.writeFileSync(path.join(work, ".git"), `gitdir: ${hop}\n`);
    expect(readRepositoryState(work).operation).toBe("no_repository");
  });

  it("reads at most 4 KiB of a .git file", () => {
    const real = path.join(root, "store");
    fs.mkdirSync(real);
    fs.writeFileSync(path.join(real, "MERGE_HEAD"), "x");
    const work = path.join(root, "work");
    fs.mkdirSync(work);
    fs.writeFileSync(path.join(work, ".git"), `gitdir: ${real}\n${"x".repeat(10_000)}`);
    expect(readRepositoryState(work).operation).toBe("merge");
    fs.writeFileSync(path.join(work, ".git"), `gitdir: ${"a".repeat(5000)}\n`);
    expect(readRepositoryState(work).operation).toBe("no_repository");
  });

  it("detects a state file of any size without reading beyond the cap", () => {
    const dir = gitDir();
    fs.writeFileSync(path.join(dir, "MERGE_HEAD"), "x".repeat(100_000));
    const read = vi.spyOn(fs, "readFileSync");
    expect(readRepositoryState(root).operation).toBe("merge");
    expect(read).not.toHaveBeenCalled();
  });

  it("never opens the git index", () => {
    const dir = gitDir("MERGE_HEAD");
    fs.writeFileSync(path.join(dir, "index"), "DIRC");
    const seen: string[] = [];
    for (const name of [
      "lstatSync",
      "statSync",
      "openSync",
      "readFileSync",
      "readdirSync",
      "existsSync",
    ] as const) {
      const original = fs[name] as (...args: unknown[]) => unknown;
      vi.spyOn(fs, name as "lstatSync").mockImplementation(((...args: unknown[]) => {
        seen.push(String(args[0]));
        return original(...args);
      }) as never);
    }
    readRepositoryState(root);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.filter((p) => path.basename(p) === "index")).toEqual([]);
  });
});
