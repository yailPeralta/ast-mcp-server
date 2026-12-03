import { createHash } from "node:crypto";
import childProcess from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createServer } from "../src/server.js";
import { clearProjectSessions } from "../src/services/project.js";
import { createProjectFixture, type ProjectFixture } from "./helpers/project-fixture.js";

const block = (current: string, incoming: string): string =>
  `<<<<<<< HEAD\n${current}=======\n${incoming}>>>>>>> feature\n`;
const BLOCK = block("const a = 1;\n", "const a = 2;\n");

let client: Client;
let fixture: ProjectFixture;

beforeEach(async () => {
  fixture = await createProjectFixture({ "src/clean.ts": "export const clean = 1;\n" });
  client = new Client({ name: "get-conflicts-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([createServer().connect(serverTransport), client.connect(clientTransport)]);
});

afterEach(async () => {
  await client.close();
  await fixture.cleanup();
  clearProjectSessions();
  vi.restoreAllMocks();
});

async function call(args: Record<string, unknown>) {
  return client.callTool({
    name: "ast_get_conflicts",
    arguments: { project_root: fixture.root, ...args },
  });
}

async function read(args: Record<string, unknown> = {}) {
  const result = await call(args);
  expect(result.isError).not.toBe(true);
  return result.structuredContent as Record<string, any>;
}

function errorCode(result: Awaited<ReturnType<typeof call>>): string {
  expect(result.isError).toBe(true);
  const [first] = result.content as Array<{ text: string }>;
  return (JSON.parse(first!.text) as { error: { code: string } }).error.code;
}

function treeDigest(root: string): string {
  const digest = createHash("sha256");
  const visit = (dir: string): void => {
    for (const name of fs.readdirSync(dir).sort()) {
      const full = path.join(dir, name);
      if (fs.statSync(full).isDirectory()) visit(full);
      else digest.update(`${path.relative(root, full)}\0`).update(fs.readFileSync(full));
    }
  };
  visit(root);
  return digest.digest("hex");
}

describe("ast_get_conflicts", () => {
  it("reports a clean tree as an empty list with markers_only coverage", async () => {
    const out = await read();
    expect(out.hunks).toEqual([]);
    expect(out.files).toEqual([]);
    expect(out.coverage).toBe("markers_only");
    expect(out.limitations).toEqual([
      "modify_delete_conflicts_not_detected",
      "binary_conflicts_without_markers_not_detected",
      "conflicts_without_markers_not_detected",
    ]);
    expect(out.page).toEqual({
      offset: 0,
      limit: 20,
      total_hunks: 0,
      remaining: 0,
      has_more: false,
      next_offset: null,
    });
    expect(out.repository.operation).toBe("no_repository");
  });

  it("rejects a missing or invalid project root with the existing public codes", async () => {
    expect(errorCode(await call({ project_root: path.join(fixture.root, "nope") }))).toBe(
      "PROJECT_NOT_FOUND",
    );
    const missing = await client.callTool({ name: "ast_get_conflicts", arguments: {} });
    expect(missing.isError).toBe(true);
  });

  it("rejects unknown input properties", async () => {
    const result = await call({ surprise: true });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain("Unrecognized key");
    const tool = (await client.listTools()).tools.find((t) => t.name === "ast_get_conflicts");
    expect(tool?.inputSchema.additionalProperties).toBe(false);
  });

  it("shows a hunk with roles, labels, context and the documented defaults", async () => {
    await fixture.write("src/a.ts", `l1\nl2\nl3\n${BLOCK}r1\nr2\nr3\n`);
    await fixture.write(".git/MERGE_HEAD", "abc\n");
    const out = await read();
    expect(out.repository).toEqual({
      operation: "merge",
      roles: { current: "branch_head", incoming: "merged_branch" },
    });
    expect(out.files).toEqual([
      {
        file: "src/a.ts",
        class: "typescript",
        resolvable: true,
        gate: "typescript_diagnostics",
        strength: "compiler",
        hunk_count: 1,
      },
    ]);
    const [hunk] = out.hunks;
    expect(hunk).toMatchObject({
      file: "src/a.ts",
      line_start: 4,
      line_end: 8,
      style: "merge",
      labels: { current: "HEAD", incoming: "feature" },
      current: { text: "const a = 1;\n", lines: 1, omitted_lines: 0 },
      incoming: { text: "const a = 2;\n", lines: 1, omitted_lines: 0 },
      context_before: "l2\nl3\n",
      context_after: "r1\nr2\n",
      classification: "needs_judgment",
      suggestion: null,
    });
    expect(hunk.hunk_id).toMatch(/^[0-9a-f]{16}$/);
    expect(hunk.base).toBeUndefined();
  });

  it("includes a base only for diff3 hunks and honors context_lines", async () => {
    await fixture.write(
      "src/a.ts",
      "a\nb\n<<<<<<< HEAD\nx\n||||||| base\no\n=======\ny\n>>>>>>> feature\nc\nd\n",
    );
    const out = await read({ context_lines: 0 });
    const [hunk] = out.hunks;
    expect(hunk.style).toBe("diff3");
    expect(hunk.base).toEqual({ text: "o\n", lines: 1, omitted_lines: 0 });
    expect(hunk.labels).toEqual({ current: "HEAD", base: "base", incoming: "feature" });
    expect(hunk.context_before).toBe("");
    expect(hunk.context_after).toBe("");
  });

  it("cuts a side at max_side_lines and reports omitted_lines", async () => {
    const many = Array.from({ length: 100 }, (_, i) => `line ${i}\n`).join("");
    await fixture.write("src/a.ts", block(many, "short\n"));
    const defaults = (await read()).hunks[0];
    expect(defaults.current.lines).toBe(100);
    expect(defaults.current.omitted_lines).toBe(60);
    expect(defaults.current.text.split("\n").filter(Boolean)).toHaveLength(40);
    const custom = (await read({ max_side_lines: 5 })).hunks[0];
    expect(custom.current.omitted_lines).toBe(95);
  });

  it("cuts a side over 8 KiB on a line boundary and reports omitted_lines", async () => {
    const wide = Array.from({ length: 30 }, () => `${"x".repeat(999)}\n`).join("");
    await fixture.write("src/a.ts", block(wide, "short\n"));
    const side = (await read({ max_side_lines: 400 })).hunks[0].current;
    expect(side.lines).toBe(30);
    expect(Buffer.byteLength(side.text)).toBeLessThanOrEqual(8192);
    expect(side.text.endsWith("\n")).toBe(true);
    expect(side.omitted_lines).toBe(30 - side.text.split("\n").length + 1);
    expect(side.omitted_lines).toBeGreaterThan(0);
  });

  it("paginates hunks with remaining and next_offset", async () => {
    await fixture.write("src/a.ts", Array.from({ length: 25 }, () => BLOCK).join("mid\n"));
    const first = await read();
    expect(first.hunks).toHaveLength(20);
    expect(first.page).toEqual({
      offset: 0,
      limit: 20,
      total_hunks: 25,
      remaining: 5,
      has_more: true,
      next_offset: 20,
    });
    const second = await read({ offset: 20 });
    expect(second.hunks).toHaveLength(5);
    expect(second.page).toMatchObject({ remaining: 0, has_more: false, next_offset: null });
    expect(second.inventory_hash).toBe(first.inventory_hash);
  });

  it("lists inventory-only files without hunks and a hint", async () => {
    await fixture.write("yarn.lock", BLOCK);
    const out = await read();
    expect(out.hunks).toEqual([]);
    expect(out.files[0]).toMatchObject({
      file: "yarn.lock",
      class: "lockfile",
      resolvable: false,
      reason: "lockfile",
      hint: expect.any(String),
    });
  });

  it("degrades to a best-effort inventory when the project fails to load", async () => {
    await fixture.write("src/a.ts", BLOCK);
    await fixture.write("data.json", BLOCK);
    await fixture.write("tsconfig.json", '{ "compilerOptions": ');
    const out = await read();
    const byFile = Object.fromEntries(out.files.map((f: any) => [f.file, f]));
    expect(byFile["src/a.ts"]).toMatchObject({ resolvable: false, reason: "project_unavailable" });
    expect(byFile["data.json"]).toMatchObject({ resolvable: true, class: "json" });
    expect(out.hunks.map((h: any) => h.file)).toEqual(["data.json", "src/a.ts"]);
  });

  it("has no side effects: no subprocess, no writes, tree and index unchanged", async () => {
    await fixture.write("src/a.ts", BLOCK);
    await fixture.write(".git/index", "INDEXBYTES");
    await fixture.write(".git/MERGE_HEAD", "abc\n");
    const before = treeDigest(fixture.root);
    const spies = (
      ["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"] as const
    ).map((name) => vi.spyOn(childProcess, name));
    const writes = [vi.spyOn(fs, "writeFileSync"), vi.spyOn(fs, "renameSync")];
    await read();
    for (const spy of [...spies, ...writes]) expect(spy).not.toHaveBeenCalled();
    expect(treeDigest(fixture.root)).toBe(before);
    expect(fs.readFileSync(path.join(fixture.root, ".git/index"), "utf8")).toBe("INDEXBYTES");
  });
});
