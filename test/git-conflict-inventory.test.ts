import childProcess from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  collectConflictInventory,
  inventoryProjectFrom,
  pageHunks,
  type InventoryProject,
} from "../src/services/git-conflict-inventory.js";
import { withProject } from "../src/services/project.js";
import { createProjectFixture } from "./helpers/project-fixture.js";

const BLOCK = "<<<<<<< HEAD\nA\n=======\nB\n>>>>>>> feature\n";
const DIFF3 = "<<<<<<< HEAD\nA\n||||||| base\nO\n=======\nB\n>>>>>>> feature\n";

let root: string;

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "conflict-inventory-")));
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

function put(rel: string, content: string | Buffer): string {
  const target = path.join(root, rel);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content);
  return target;
}

function evidence(over: Partial<Record<keyof InventoryProject, string[]>> = {}): InventoryProject {
  const abs = (list: string[] | undefined): Set<string> =>
    new Set((list ?? []).map((rel) => path.join(root, rel)));
  return {
    programFiles: abs(over.programFiles),
    templateFiles: abs(over.templateFiles),
    configFiles: abs(over.configFiles),
  };
}

function fileOf(inventory: ReturnType<typeof collectConflictInventory>, rel: string) {
  const entry = inventory.files.find((file) => file.file === rel);
  if (entry === undefined) throw new Error(`no inventory entry for ${rel}`);
  return entry;
}

describe("collectConflictInventory file classes", () => {
  it("shows hunks with their own gate for ts, template and json files", () => {
    put("src/a.ts", BLOCK);
    put("src/a.html", BLOCK);
    put("data.json", BLOCK);
    put("clean.ts", "const a = 1;\n");
    const inv = collectConflictInventory(
      root,
      evidence({ programFiles: ["src/a.ts"], templateFiles: ["src/a.html"] }),
    );
    expect(inv.files.map((f) => [f.file, f.class, f.resolvable, f.gate, f.strength])).toEqual([
      ["data.json", "json", true, "json_parse", "syntax_only"],
      ["src/a.html", "template", true, "angular_template_check", "advisory"],
      ["src/a.ts", "typescript", true, "typescript_diagnostics", "compiler"],
    ]);
    expect(inv.hunks).toHaveLength(3);
    expect(inv.hunks[0]!.classification).toBe("needs_judgment");
  });

  it.each([
    ["package-lock.json", "lockfile", "lockfile"],
    ["yarn.lock", "lockfile", "lockfile"],
    ["dist/out.js", "generated", "generated"],
    ["app.min.js", "generated", "generated"],
    ["app.js.map", "generated", "generated"],
    ["tsconfig.base.json", "project_config", "project_config"],
    ["notes.yml", "unsupported", "unsupported_type"],
    ["README.md", "unsupported", "unsupported_type"],
    ["requirements.txt", "unsupported", "unsupported_type"],
    ["README.sh", "unsupported", "unsupported_type"],
  ])("lists %s as inventory-only %s", (rel, cls, reason) => {
    put(rel, BLOCK);
    const inv = collectConflictInventory(root, evidence({ configFiles: ["tsconfig.base.json"] }));
    expect(fileOf(inv, rel)).toMatchObject({
      class: cls,
      resolvable: false,
      reason,
      hunk_count: 1,
    });
    expect(fileOf(inv, rel).hint).toEqual(expect.any(String));
    expect(inv.hunks).toEqual([]);
  });

  it("classifies a tsconfig chain member by evidence", () => {
    put("configs/shared.json", BLOCK);
    const inv = collectConflictInventory(root, evidence({ configFiles: ["configs/shared.json"] }));
    expect(fileOf(inv, "configs/shared.json").class).toBe("project_config");
  });

  it("lists a binary with an opener prefix without content, and skips one without", () => {
    put("with.bin", Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from("\n" + BLOCK)]));
    put("without.bin", Buffer.from([0, 1, 2, 3]));
    const inv = collectConflictInventory(root, evidence());
    expect(inv.files).toHaveLength(1);
    expect(fileOf(inv, "with.bin")).toMatchObject({ class: "binary", resolvable: false });
    expect(inv.hunks).toEqual([]);
  });

  it("reports non-UTF-8 and malformed files as inventory-only", () => {
    put("bad.ts", Buffer.concat([Buffer.from(BLOCK), Buffer.from([0xff, 0xfe, 0x0a])]));
    put("open.ts", "<<<<<<< HEAD\nA\n");
    const inv = collectConflictInventory(root, evidence({ programFiles: ["bad.ts", "open.ts"] }));
    expect(fileOf(inv, "bad.ts")).toMatchObject({ resolvable: false, reason: "non_utf8" });
    expect(fileOf(inv, "open.ts")).toMatchObject({
      resolvable: false,
      reason: "malformed",
      malformed: { line: 1, reason: "unclosed" },
    });
    expect(inv.hunks).toEqual([]);
  });

  it("skips a clean false positive and gives every unresolvable file a hint", () => {
    put("doc.md", "text\n<<<<<<< HEAD\nonly an opener\n");
    put("fine.ts", "<<<<<<<x not a marker\n");
    put("lock.yaml", "x");
    const inv = collectConflictInventory(root, evidence());
    expect(inv.files.map((f) => f.file)).toEqual(["doc.md"]);
    for (const file of inv.files) if (!file.resolvable) expect(file.hint).toBeTruthy();
  });
});

describe("collectConflictInventory project evidence", () => {
  it("marks ts outside the program and templates outside the evidence unresolvable but shown", () => {
    put("src/stray.ts", DIFF3);
    put("src/lone.html", BLOCK);
    const inv = collectConflictInventory(root, evidence());
    expect(fileOf(inv, "src/stray.ts")).toMatchObject({
      resolvable: false,
      reason: "outside_program",
    });
    expect(fileOf(inv, "src/lone.html")).toMatchObject({
      class: "template",
      resolvable: false,
      reason: "outside_template_evidence",
    });
    expect(inv.hunks).toHaveLength(2);
  });

  it("falls back to project_unavailable for ts and template while json is unaffected", () => {
    put("a.ts", BLOCK);
    put("a.html", BLOCK);
    put("a.json", BLOCK);
    put("package-lock.json", BLOCK);
    const inv = collectConflictInventory(root, undefined);
    expect(fileOf(inv, "a.ts")).toMatchObject({ resolvable: false, reason: "project_unavailable" });
    expect(fileOf(inv, "a.html")).toMatchObject({
      resolvable: false,
      reason: "project_unavailable",
    });
    expect(fileOf(inv, "a.json")).toMatchObject({ resolvable: true, gate: "json_parse" });
    expect(fileOf(inv, "package-lock.json").class).toBe("lockfile");
    expect(inv.hunks).toHaveLength(3);
  });

  it("builds evidence from a loaded project", async () => {
    const fixture = await createProjectFixture({ "src/a.ts": BLOCK, "src/b.ts": "export {};\n" });
    try {
      const real = fs.realpathSync(fixture.root);
      await withProject(fixture.root, (context) => {
        const project = inventoryProjectFrom(context);
        expect([...project.programFiles]).toContain(path.join(real, "src/a.ts"));
        expect([...project.configFiles]).toEqual([path.join(real, "tsconfig.json")]);
      });
    } finally {
      await fixture.cleanup();
    }
  });
});

describe("collectConflictInventory bounds", () => {
  it("truncates on the entry limit and on oversized files", () => {
    for (const name of ["a", "b", "c", "d"]) put(`${name}.json`, BLOCK);
    const entries = collectConflictInventory(root, evidence(), { maxEntries: 2 });
    expect(entries.scan).toMatchObject({ truncated: true, truncated_reason: "entry_limit" });
    put("big.json", BLOCK + "x".repeat(100));
    const big = collectConflictInventory(root, evidence(), { maxFileBytes: 50 });
    expect(big.scan).toMatchObject({ truncated: true, truncated_reason: "file_size_limit" });
    expect(big.files.map((f) => f.file)).not.toContain("big.json");
    expect(collectConflictInventory(root, evidence()).scan.truncated).toBe(false);
  });

  it("skips symlinks, .git, node_modules and .yarn", () => {
    put(".git/x.json", BLOCK);
    put("node_modules/p/x.json", BLOCK);
    put(".yarn/x.json", BLOCK);
    put("real.json", BLOCK);
    fs.symlinkSync(path.join(root, "real.json"), path.join(root, "link.json"));
    const inv = collectConflictInventory(root, evidence());
    expect(inv.files.map((f) => f.file)).toEqual(["real.json"]);
    expect(inv.scan.excluded_directories).toEqual([".git", ".yarn", "node_modules"]);
  });

  it("keeps the inventory hash stable and sensitive to drift", () => {
    put("a.json", BLOCK);
    const first = collectConflictInventory(root, evidence());
    expect(collectConflictInventory(root, evidence()).inventory_hash).toBe(first.inventory_hash);
    put("a.json", BLOCK.replace("A", "AA"));
    expect(collectConflictInventory(root, evidence()).inventory_hash).not.toBe(
      first.inventory_hash,
    );
  });

  it("paginates hunks flattened by (file, line)", () => {
    put("a.json", BLOCK + "mid\n" + BLOCK);
    put("b.json", BLOCK);
    const inv = collectConflictInventory(root, evidence());
    expect(inv.hunks.map((h) => [h.file, h.hunk.lineStart])).toEqual([
      ["a.json", 1],
      ["a.json", 7],
      ["b.json", 1],
    ]);
    const first = pageHunks(inv, 0, 2);
    expect(first).toMatchObject({ total_hunks: 3, remaining: 1, has_more: true, next_offset: 2 });
    expect(first.hunks).toHaveLength(2);
    const last = pageHunks(inv, 2, 2);
    expect(last).toMatchObject({ remaining: 0, has_more: false, next_offset: null });
    expect(last.hunks[0]!.file).toBe("b.json");
  });
});

describe("collectConflictInventory side effects", () => {
  it("spawns no subprocess and leaves workspace bytes unchanged", () => {
    put("a.json", BLOCK);
    put("b.ts", "const a = 1;\n");
    const before = new Map(
      ["a.json", "b.ts"].map((rel) => [rel, fs.readFileSync(path.join(root, rel), "utf8")]),
    );
    const spies = (
      ["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"] as const
    ).map((name) => vi.spyOn(childProcess, name));
    const writes = [
      vi.spyOn(fs, "writeFileSync"),
      vi.spyOn(fs, "unlinkSync"),
      vi.spyOn(fs, "renameSync"),
    ];
    collectConflictInventory(root, evidence());
    for (const spy of [...spies, ...writes]) expect(spy).not.toHaveBeenCalled();
    for (const [rel, content] of before) {
      expect(fs.readFileSync(path.join(root, rel), "utf8")).toBe(content);
    }
  });
});
