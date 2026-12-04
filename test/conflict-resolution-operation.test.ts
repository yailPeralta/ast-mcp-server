import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as typecheck from "../src/services/angular-template-typecheck.js";
import {
  prepareResolveConflicts,
  type ConflictResolution,
} from "../src/services/conflict-resolution-operation.js";
import * as diagnostics from "../src/services/diagnostics.js";
import * as inventory from "../src/services/git-conflict-inventory.js";
import { parseConflicts } from "../src/services/git-conflict-markers.js";
import {
  applyOperation,
  clearOperationsForTests,
  exportOperationRecord,
} from "../src/services/operations.js";
import { clearProjectSessions, createFreshProject } from "../src/services/project.js";
import { classifyPublicError, PublicOperationalError } from "../src/services/public-errors.js";
import { createRequestContext } from "../src/services/request-context.js";
import { createWorkspaceSnapshot, hashBytes } from "../src/services/workspace.js";
import { createAngularFixture } from "./helpers/angular-fixture.js";
import { createProjectFixture, type ProjectFixture } from "./helpers/project-fixture.js";

const fixtures: ProjectFixture[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  clearOperationsForTests();
  clearProjectSessions();
  await Promise.all(fixtures.splice(0).map((fixture) => fixture.cleanup()));
});

const block = (current: string, incoming: string): string[] => [
  "<<<<<<< HEAD",
  current,
  "=======",
  incoming,
  ">>>>>>> feature",
];
const lines = (...parts: string[][]): string => `${parts.flat().join("\n")}\n`;

const A_TS = lines(
  ["export const a = 1;"],
  block('export const x: string = "current";', 'export const x: string = "incoming";'),
  ["export const b = 2;"],
  block("export const y = 1;", "export const y = 2;"),
);
const B_TS = lines(block("export const z = 1;", "export const z = 2;"));
const PACKAGE_JSON = lines(["{"], block('  "name": "current",', '  "name": "incoming",'), [
  '  "version": "1.0.0"',
  "}",
]);

async function setup(files: Record<string, string>): Promise<ProjectFixture> {
  const fixture = await createProjectFixture(files);
  fixtures.push(fixture);
  return fixture;
}

function idsOf(text: string, file: string): string[] {
  const parsed = parseConflicts(text, file);
  if (parsed.status !== "conflicted") throw new Error(`${file} has no conflicts`);
  return parsed.hunks.map((hunk) => hunk.id);
}

const choose = (ids: readonly string[], choice: ConflictResolution["choice"]) =>
  ids.map((hunk_id) => ({ hunk_id, choice }) as ConflictResolution);

const prepare = (
  fixture: ProjectFixture,
  resolutions: readonly ConflictResolution[],
  options: { allowNewErrors?: boolean; blockOnTemplateErrors?: boolean } = {},
) =>
  prepareResolveConflicts(
    { projectRoot: fixture.root, resolutions, ...options },
    createRequestContext(),
  );

async function treeDigest(root: string): Promise<string> {
  const hash = createHash("sha256");
  for (const name of (await readdir(root, { recursive: true })).sort()) {
    hash.update(name);
    const full = path.join(root, name);
    if ((await stat(full)).isFile()) hash.update(await readFile(full));
  }
  return hash.digest("hex");
}

describe("complete choices", () => {
  it("prepares one resolve_conflicts plan and writes nothing", async () => {
    const fixture = await setup({ "src/a.ts": A_TS });
    const before = createWorkspaceSnapshot(createFreshProject(fixture.root)).digest;
    const digest = await treeDigest(fixture.root);

    const { operation, resolution } = await prepare(
      fixture,
      choose(idsOf(A_TS, "src/a.ts"), "current"),
    );

    expect(operation.kind).toBe("resolve_conflicts");
    expect(operation.plan_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(operation.blocked).toBe(false);
    expect(operation.affected_files.map((file) => file.file)).toEqual(["src/a.ts"]);
    expect(resolution.files).toEqual([
      {
        file: "src/a.ts",
        hunks_resolved: 2,
        checks: [
          { gate: "typescript_diagnostics", strength: "compiler" },
          { gate: "byte_confinement", strength: "structural" },
        ],
      },
    ]);
    expect(createWorkspaceSnapshot(createFreshProject(fixture.root)).digest).toBe(before);
    expect(await treeDigest(fixture.root)).toBe(digest);
  });

  it("puts incoming before current for both_incoming_first and removes the markers", async () => {
    const fixture = await setup({ "src/b.ts": B_TS });
    const { operation } = await prepare(
      fixture,
      choose(idsOf(B_TS, "src/b.ts"), "both_incoming_first"),
      { allowNewErrors: true },
    );
    await applyOperation(operation.operation_id, operation.plan_hash);

    expect(await fixture.read("src/b.ts")).toBe("export const z = 2;\nexport const z = 1;\n");
  });

  it("covers two conflicted files in one plan", async () => {
    const fixture = await setup({ "src/a.ts": A_TS, "src/b.ts": B_TS });
    const resolutions = [
      ...choose(idsOf(A_TS, "src/a.ts"), "incoming"),
      ...choose(idsOf(B_TS, "src/b.ts"), "current"),
    ];

    const { operation, resolution } = await prepare(fixture, resolutions, {
      allowNewErrors: true,
    });

    expect(operation.affected_files.map((file) => file.file)).toEqual(["src/a.ts", "src/b.ts"]);
    expect(resolution.files.map((file) => [file.file, file.hunks_resolved])).toEqual([
      ["src/a.ts", 2],
      ["src/b.ts", 1],
    ]);
  });
});

describe("workspace-wide coverage", () => {
  it("refuses to resolve one file while another keeps its hunks", async () => {
    const fixture = await setup({ "src/a.ts": A_TS, "src/b.ts": B_TS });
    const digest = await treeDigest(fixture.root);

    await expect(
      prepare(fixture, choose(idsOf(A_TS, "src/a.ts"), "current")),
    ).rejects.toMatchObject({
      code: "MUTATION_BLOCKED",
      message: expect.stringContaining("src/b.ts"),
    });
    expect(await treeDigest(fixture.root)).toBe(digest);
  });

  it("refuses a partial choice inside one file", async () => {
    const fixture = await setup({ "src/a.ts": A_TS });
    const [first] = idsOf(A_TS, "src/a.ts");

    await expect(prepare(fixture, choose([first!], "current"))).rejects.toMatchObject({
      code: "MUTATION_BLOCKED",
      message: expect.stringContaining("src/a.ts"),
    });
  });

  it("refuses when another conflicted program file is malformed", async () => {
    const broken = "export const q = 1;\n<<<<<<< HEAD\nexport const q = 2;\n";
    const fixture = await setup({ "src/b.ts": B_TS, "src/broken.ts": broken });

    await expect(
      prepare(fixture, choose(idsOf(B_TS, "src/b.ts"), "current")),
    ).rejects.toMatchObject({
      code: "MUTATION_BLOCKED",
      message: expect.stringContaining("broken.ts"),
    });
  });

  it("ignores a malformed conflicted file outside the program", async () => {
    const broken = "export const q = 1;\n<<<<<<< HEAD\nexport const q = 2;\n";
    const fixture = await setup({ "src/b.ts": B_TS, "scripts/broken.ts": broken });

    const { operation } = await prepare(fixture, choose(idsOf(B_TS, "src/b.ts"), "current"));

    expect(operation.affected_files.map((file) => file.file)).toEqual(["src/b.ts"]);
  });
});

describe("request errors", () => {
  const ID = "0123456789abcdef";

  it.each([
    [
      "a duplicate hunk id",
      [
        { hunk_id: ID, choice: "current" },
        { hunk_id: ID, choice: "incoming" },
      ],
    ],
    ["text without custom", [{ hunk_id: ID, choice: "current", text: "x" }]],
    ["custom without text", [{ hunk_id: ID, choice: "custom" }]],
    ["no resolutions", []],
    ["a text over 64 KiB", [{ hunk_id: ID, choice: "custom", text: "x".repeat(64 * 1024 + 1) }]],
    [
      "more than 1 MiB of text",
      Array.from({ length: 17 }, (_, i) => ({
        hunk_id: i.toString(16).padStart(16, "0"),
        choice: "custom" as const,
        text: "x".repeat(64 * 1024),
      })),
    ],
    [
      "more than 2000 resolutions",
      Array.from({ length: 2001 }, (_, i) => ({
        hunk_id: i.toString(16).padStart(16, "0"),
        choice: "current" as const,
      })),
    ],
  ] as [string, ConflictResolution[]][])("rejects %s as INVALID_INPUT", async (_name, input) => {
    const fixture = await setup({ "src/b.ts": B_TS });

    await expect(prepare(fixture, input)).rejects.toMatchObject({ code: "INVALID_INPUT" });
  });

  it("reports an unknown id and an id edited since the inventory as STALE_WORKSPACE", async () => {
    const fixture = await setup({ "src/b.ts": B_TS });
    const [id] = idsOf(B_TS, "src/b.ts");
    await writeFile(path.join(fixture.root, "src/b.ts"), B_TS.replace("z = 2", "z = 3"));

    await expect(prepare(fixture, choose([id!], "current"))).rejects.toMatchObject({
      code: "STALE_WORKSPACE",
    });
    await expect(prepare(fixture, choose([ID], "current"))).rejects.toMatchObject({
      code: "STALE_WORKSPACE",
    });
  });

  it.each([
    ["a lockfile", "package-lock.json", PACKAGE_JSON],
    ["a tsconfig file", "tsconfig.build.json", PACKAGE_JSON],
    ["a TypeScript file outside the program", "scripts/x.ts", B_TS],
  ])("rejects a hunk of %s as INVALID_INPUT", async (_name, file, text) => {
    const fixture = await setup({ "src/b.ts": B_TS, [file]: text });

    await expect(prepare(fixture, choose(idsOf(text, file), "current"))).rejects.toMatchObject({
      code: "INVALID_INPUT",
    });
  });

  it("does not let an unresolvable conflicted file block coverage", async () => {
    const fixture = await setup({ "src/b.ts": B_TS, "yarn.lock": PACKAGE_JSON });

    const { operation } = await prepare(fixture, choose(idsOf(B_TS, "src/b.ts"), "current"));

    expect(operation.affected_files.map((file) => file.file)).toEqual(["src/b.ts"]);
  });
});

describe("routing and gates", () => {
  it("routes a non-program JSON file through the pinned auxiliary path", async () => {
    const fixture = await setup({ "src/b.ts": B_TS, "data/package.json": PACKAGE_JSON });
    const snapshot = createWorkspaceSnapshot(createFreshProject(fixture.root));
    const resolutions = [
      ...choose(idsOf(B_TS, "src/b.ts"), "current"),
      {
        hunk_id: idsOf(PACKAGE_JSON, "data/package.json")[0]!,
        choice: "custom" as const,
        text: '  "name": "merged",',
      },
    ];

    const { operation, resolution } = await prepare(fixture, resolutions);

    expect(operation.affected_files.map((file) => file.file)).toEqual([
      "data/package.json",
      "src/b.ts",
    ]);
    expect(operation.workspace_file_count).toBe(snapshot.fileCount + 1);
    expect(resolution.files.find((file) => file.file === "data/package.json")?.checks).toEqual([
      { gate: "json_parse", strength: "syntax_only" },
      { gate: "byte_confinement", strength: "structural" },
    ]);
    expect(operation.preview).toContain('+  "name": "merged",');
  });

  it.each([
    ["duplicate keys", { choice: "both_current_first" as const }],
    ["invalid JSON", { choice: "custom" as const, text: '  "name": ' }],
  ])("throws MUTATION_BLOCKED for %s even with allow_new_errors", async (_name, pick) => {
    const fixture = await setup({ "data/package.json": PACKAGE_JSON });
    const id = idsOf(PACKAGE_JSON, "data/package.json")[0]!;

    await expect(
      prepare(fixture, [{ hunk_id: id, ...pick }], { allowNewErrors: true }),
    ).rejects.toMatchObject({ code: "MUTATION_BLOCKED" });
  });

  it("throws MUTATION_BLOCKED for a marker line in custom text", async () => {
    const fixture = await setup({ "src/b.ts": B_TS });
    const id = idsOf(B_TS, "src/b.ts")[0]!;

    await expect(
      prepare(fixture, [{ hunk_id: id, choice: "custom", text: "a\n=======\nb" }]),
    ).rejects.toMatchObject({ code: "MUTATION_BLOCKED" });
  });

  it("blocks a plan that introduces a TypeScript error unless allow_new_errors is set", async () => {
    const fixture = await setup({ "src/b.ts": B_TS });
    const resolutions = [
      {
        hunk_id: idsOf(B_TS, "src/b.ts")[0]!,
        choice: "custom" as const,
        text: "export const z = ;",
      },
    ];

    const blocked = await prepare(fixture, resolutions);
    clearOperationsForTests();
    const allowed = await prepare(fixture, resolutions, { allowNewErrors: true });

    expect(blocked.operation.blocked).toBe(true);
    expect(blocked.operation.block_reason).toMatch(/new TypeScript error/);
    expect(allowed.operation.blocked).toBe(false);
  });

  it("never reports a plan as verified when the diagnostics delta is incomplete", async () => {
    const fixture = await setup({ "src/b.ts": B_TS });
    vi.spyOn(diagnostics, "compareObservedDiagnostics").mockImplementation(() => {
      throw new PublicOperationalError(
        "INCOMPLETE_EVIDENCE",
        "The diagnostics delta is incomplete.",
      );
    });

    await expect(
      prepare(fixture, choose(idsOf(B_TS, "src/b.ts"), "current")),
    ).rejects.toMatchObject({
      code: "INCOMPLETE_EVIDENCE",
    });
  });

  it("refuses to apply after a pinned JSON file drifted and writes nothing", async () => {
    const fixture = await setup({ "data/package.json": PACKAGE_JSON });
    const id = idsOf(PACKAGE_JSON, "data/package.json")[0]!;
    const { operation } = await prepare(fixture, choose([id], "incoming"));
    const drifted = PACKAGE_JSON.replace("1.0.0", "2.0.0");
    await writeFile(path.join(fixture.root, "data/package.json"), drifted);

    const failure = await applyOperation(operation.operation_id, operation.plan_hash).catch(
      (error: unknown) => error,
    );

    expect(classifyPublicError(failure).code).toBe("CONFLICT");
    expect(await fixture.read("data/package.json")).toBe(drifted);
  });
});

describe("evidence limits", () => {
  it("reports INCOMPLETE_EVIDENCE when the walk is truncated inside the lock", async () => {
    const fixture = await setup({ "src/b.ts": B_TS });
    const real = inventory.collectConflictInventory;
    vi.spyOn(inventory, "collectConflictInventory").mockImplementation((...args) => {
      const result = real(...args);
      return {
        ...result,
        scan: { ...result.scan, truncated: true, truncated_reason: "entry_limit" },
      };
    });

    await expect(
      prepare(fixture, choose(idsOf(B_TS, "src/b.ts"), "current")),
    ).rejects.toMatchObject({
      code: "INCOMPLETE_EVIDENCE",
    });
  });

  it("reports NOT_FOUND when no file has conflict markers", async () => {
    const fixture = await setup({ "src/clean.ts": "export const clean = 1;\n" });

    await expect(prepare(fixture, choose(["0123456789abcdef"], "current"))).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("reports REQUEST_CANCELLED and writes nothing when cancelled during prepare", async () => {
    const fixture = await setup({ "src/b.ts": B_TS });
    const controller = new AbortController();
    const real = inventory.collectConflictInventory;
    vi.spyOn(inventory, "collectConflictInventory").mockImplementation((...args) => {
      const result = real(...args);
      controller.abort();
      return result;
    });
    const digest = await treeDigest(fixture.root);

    await expect(
      prepareResolveConflicts(
        { projectRoot: fixture.root, resolutions: choose(idsOf(B_TS, "src/b.ts"), "current") },
        createRequestContext(controller.signal),
      ),
    ).rejects.toMatchObject({ code: "REQUEST_CANCELLED" });
    expect(await treeDigest(fixture.root)).toBe(digest);
  });
});

describe("apply roundtrip", () => {
  async function gitFixture(index: Buffer): Promise<ProjectFixture> {
    const fixture = await setup({ "src/a.ts": A_TS, "data/package.json": PACKAGE_JSON });
    const git = path.join(fixture.root, ".git");
    await mkdir(path.join(git, "refs"), { recursive: true });
    await writeFile(path.join(git, "HEAD"), "ref: refs/heads/main\n");
    await writeFile(path.join(git, "MERGE_HEAD"), `${"a".repeat(40)}\n`);
    await writeFile(path.join(git, "index"), index);
    return fixture;
  }

  it.each([
    ["a staged entry", Buffer.from("DIRC\0\0\0\u0002\0\0\0\u0001staged-entry")],
    ["an empty index", Buffer.alloc(0)],
  ])("applies the plan and leaves .git byte-identical with %s", async (_name, index) => {
    const fixture = await gitFixture(index);
    const git = path.join(fixture.root, ".git");
    const gitDigest = await treeDigest(git);
    const resolutions = [
      ...choose(idsOf(A_TS, "src/a.ts"), "incoming"),
      ...choose(idsOf(PACKAGE_JSON, "data/package.json"), "current"),
    ];

    const { operation } = await prepare(fixture, resolutions);
    expect(await treeDigest(git)).toBe(gitDigest);
    const applied = await applyOperation(operation.operation_id, operation.plan_hash);

    expect(applied).toMatchObject({ kind: "resolve_conflicts", status: "applied" });
    for (const file of operation.affected_files) {
      const bytes = await readFile(path.join(fixture.root, file.file));
      expect(hashBytes(bytes)).toBe(file.updated_hash);
      expect(bytes.includes("<<<<<<<")).toBe(false);
    }
    expect(await treeDigest(git)).toBe(gitDigest);
    const replay = await applyOperation(operation.operation_id, operation.plan_hash);
    expect(replay.idempotent_replay).toBe(true);
    expect(exportOperationRecord(operation.operation_id).kind).toBe("resolve_conflicts");
  });
});

describe("template scope", () => {
  const COMPONENT = lines(
    ['import { Component } from "@angular/core";'],
    ['@Component({ selector: "app-a", templateUrl: "./a.component.html" })'],
    ["export class AComponent {"],
    ['  title = "x";'],
    block('  other = "current";', '  other = "incoming";'),
    ["}"],
  );
  const TEMPLATE = lines(["<h1>"], block("{{ title }}", "{{ title }}!"), ["</h1>"]);
  const unavailable = { status: "unavailable", reason: "compiler_cli_missing" } as const;

  async function angular(files: Record<string, string>) {
    const fixture = await createAngularFixture(files, { compiler: null });
    fixtures.push(fixture);
    return fixture;
  }

  it("checks the template of an edited component and a resolved template", async () => {
    const fixture = await angular({
      "src/a.component.ts": COMPONENT,
      "src/a.component.html": TEMPLATE,
    });
    const resolutions = [
      ...choose(idsOf(COMPONENT, "src/a.component.ts"), "current"),
      ...choose(idsOf(TEMPLATE, "src/a.component.html"), "incoming"),
    ];

    const { operation, resolution } = await prepare(fixture, resolutions);

    expect(operation.template_diagnostics).toMatchObject(unavailable);
    expect(exportOperationRecord(operation.operation_id).block_on_template_errors).toBe(false);
    expect(operation.affected_files.map((file) => file.file)).toEqual([
      "src/a.component.html",
      "src/a.component.ts",
    ]);
    expect(
      resolution.files.find((file) => file.file === "src/a.component.html")?.checks[0],
    ).toEqual({ gate: "angular_template_check", strength: "advisory" });
  });

  it("keeps a conflicted template resolvable when package.json is conflicted too", async () => {
    const fixture = await angular({
      "package.json": PACKAGE_JSON,
      "src/a.component.ts": COMPONENT,
      "src/a.component.html": TEMPLATE,
    });

    const listed = inventory.collectConflictInventory(
      fixture.root,
      inventory.inventoryProjectFrom(createFreshProject(fixture.root)),
    );
    expect(listed.files.find((file) => file.file === "src/a.component.html")).toMatchObject({
      class: "template",
      resolvable: true,
    });

    const { resolution } = await prepare(fixture, [
      ...choose(idsOf(PACKAGE_JSON, "package.json"), "current"),
      ...choose(idsOf(COMPONENT, "src/a.component.ts"), "current"),
      ...choose(idsOf(TEMPLATE, "src/a.component.html"), "incoming"),
    ]);
    expect(
      resolution.files.find((file) => file.file === "src/a.component.html")?.checks[0],
    ).toEqual({ gate: "angular_template_check", strength: "advisory" });
  });

  it("checks the owned template when only the component TypeScript is edited", async () => {
    const fixture = await angular({
      "src/a.component.ts": COMPONENT,
      "src/a.component.html": "<h1>{{ title }}</h1>\n",
    });
    const check = vi.spyOn(typecheck, "checkTemplateTypes").mockResolvedValue({
      ...unavailable,
      added: [],
      removed: [],
      addedErrors: [],
    });

    await prepare(fixture, choose(idsOf(COMPONENT, "src/a.component.ts"), "current"));

    expect(check.mock.calls[0]![0].templates.map((file) => path.basename(file))).toEqual([
      "a.component.html",
    ]);
  });

  it("runs no template check for a plan that edits TypeScript without an external template", async () => {
    const fixture = await angular({ "src/b.ts": B_TS });
    const check = vi.spyOn(typecheck, "checkTemplateTypes");

    const { operation } = await prepare(fixture, choose(idsOf(B_TS, "src/b.ts"), "current"));

    expect(check).not.toHaveBeenCalled();
    expect(operation).not.toHaveProperty("template_diagnostics");
    expect(exportOperationRecord(operation.operation_id)).not.toHaveProperty(
      "block_on_template_errors",
    );
  });
});
