import { execFile, execFileSync } from "node:child_process";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

const run = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const script = path.join(root, "scripts", "generate-conflict-fixtures.mjs");
const goldens = path.join(root, "test", "fixtures", "conflicts");

function gitSkipReason(): string | undefined {
  try {
    const out = execFileSync("git", ["--version"], { encoding: "utf8" });
    const [, major, minor] = /(\d+)\.(\d+)/.exec(out) ?? [];
    if (Number(major) < 2 || (Number(major) === 2 && Number(minor) < 35)) {
      return `git ${major}.${minor} is older than 2.35 (zdiff3 unsupported)`;
    }
    return undefined;
  } catch {
    return "git is not available";
  }
}

async function snapshot(dir: string): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const full = path.join(entry.parentPath, entry.name);
    files.set(
      path.relative(dir, full).split(path.sep).join("/"),
      (await readFile(full)).toString("base64"),
    );
  }
  return files;
}

const skipReason = gitSkipReason();
if (skipReason !== undefined) console.warn(`conflict fixture provenance skipped: ${skipReason}`);

describe("conflict fixture provenance", () => {
  it.skipIf(skipReason !== undefined)(
    "regenerates byte-identical goldens with real git",
    async () => {
      const out = await mkdtemp(path.join(tmpdir(), "conflict-fixtures-"));
      try {
        await run(process.execPath, [script, out]);
        const regenerated = await snapshot(out);
        expect([...regenerated.keys()].sort()).toEqual([
          "cherry-pick/file.txt",
          "crlf/file.txt",
          "marker-size-9/file.txt",
          "merge/file.txt",
          "rebase/file.txt",
          "revert/file.txt",
          "zdiff3/file.txt",
        ]);
        expect(regenerated).toEqual(await snapshot(goldens));
      } finally {
        await rm(out, { recursive: true, force: true });
      }
    },
    60_000,
  );
});
