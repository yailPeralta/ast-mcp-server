#!/usr/bin/env node
// Regenerates test/fixtures/conflicts/** with real git (test/generation time only).
// Usage: node scripts/generate-conflict-fixtures.mjs <output-dir>
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const FILE = "file.txt";
const DATE = "2020-01-01T00:00:00+0000";
const BASE = ["line 1", "line 2", "line 3", "base", "line 5", "line 6", "line 7"];
const ZBASE = ["top", "context", "base", "tail", "end"];

function gitEnv(home) {
  return {
    PATH: process.env.PATH ?? "",
    HOME: home,
    LC_ALL: "C",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: path.join(home, "empty-gitconfig"),
    GIT_TERMINAL_PROMPT: "0",
    GIT_EDITOR: "true",
    GIT_AUTHOR_NAME: "Fixture",
    GIT_AUTHOR_EMAIL: "fixture@example.invalid",
    GIT_AUTHOR_DATE: DATE,
    GIT_COMMITTER_NAME: "Fixture",
    GIT_COMMITTER_EMAIL: "fixture@example.invalid",
    GIT_COMMITTER_DATE: DATE,
  };
}

function scenarios() {
  const withLine = (lines, text) => lines.map((l) => (l === "base" ? text : l));
  const plain = (style, extra = {}) => ({
    style,
    base: BASE.join("\n") + "\n",
    ours: withLine(BASE, "ours").join("\n") + "\n",
    theirs: withLine(BASE, "theirs").join("\n") + "\n",
    ...extra,
  });
  const crlf = (text) => text.replaceAll("\n", "\r\n");
  const p = plain("diff3");
  return {
    merge: { ...plain("merge"), op: ["merge", "other"] },
    rebase: { ...p, op: ["rebase", "main"], checkout: "other" },
    "cherry-pick": { ...p, op: ["cherry-pick", "other"] },
    revert: { ...p, op: ["revert", "--no-edit", "other"] },
    crlf: {
      ...p,
      base: crlf(p.base),
      ours: crlf(p.ours),
      theirs: crlf(p.theirs),
      op: ["merge", "other"],
    },
    "marker-size-9": {
      ...p,
      attributes: `${FILE} conflict-marker-size=9\n`,
      op: ["merge", "other"],
    },
    zdiff3: {
      style: "zdiff3",
      base: ZBASE.join("\n") + "\n",
      ours: "top\ncontext\nours\ntail\nend\n",
      theirs: "top\ncontext\ntheirs\ntail\nend\n",
      op: ["merge", "other"],
    },
  };
}

function git(cwd, env, args, { conflict = false } = {}) {
  try {
    execFileSync("git", args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
  } catch (error) {
    if (!conflict || error.status !== 1) throw error;
  }
}

function build(name, s, home, outDir) {
  const repo = path.join(home, name);
  const env = gitEnv(home);
  const g = (args, opts) =>
    git(
      repo,
      env,
      ["-c", "core.autocrlf=false", "-c", `merge.conflictStyle=${s.style}`, ...args],
      opts,
    );
  const put = (content) => writeFileSync(path.join(repo, FILE), content);
  mkdirSync(repo, { recursive: true });
  g(["init", "-q", "-b", "main"]);
  put(s.base);
  if (s.attributes) writeFileSync(path.join(repo, ".gitattributes"), s.attributes);
  g(["add", "-A"]);
  g(["commit", "-q", "-m", "base"]);
  g(["checkout", "-q", "-b", "other"]);
  put(s.theirs);
  g(["commit", "-q", "-am", "theirs"]);
  g(["checkout", "-q", "main"]);
  put(s.ours);
  g(["commit", "-q", "-am", "ours"]);
  if (s.checkout) g(["checkout", "-q", s.checkout]);
  g(s.op, { conflict: true });
  const target = path.join(outDir, name);
  mkdirSync(target, { recursive: true });
  writeFileSync(path.join(target, FILE), readFileSync(path.join(repo, FILE)));
}

export function generateConflictFixtures(outDir) {
  const home = mkdtempSync(path.join(tmpdir(), "conflict-gen-"));
  try {
    writeFileSync(path.join(home, "empty-gitconfig"), "");
    for (const [name, scenario] of Object.entries(scenarios())) build(name, scenario, home, outDir);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const outDir = process.argv[2];
  if (!outDir) {
    process.stderr.write("usage: generate-conflict-fixtures.mjs <output-dir>\n");
    process.exit(2);
  }
  generateConflictFixtures(path.resolve(outDir));
}
