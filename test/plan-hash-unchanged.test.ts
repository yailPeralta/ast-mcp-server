import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyOperation,
  clearOperationsForTests,
  createPlan,
  exportOperationRecord,
  importOperationRecord,
  prepareRename,
  prepareReplaceBody,
  prepareScaffoldClass,
  type AuxiliaryEdit,
  type PersistedOperationRecord,
  type PreparedOperation,
} from "../src/services/operations.js";
import {
  clearProjectSessions,
  createFreshProject,
  findDeclarationByName,
  getSourceFileOrThrow,
} from "../src/services/project.js";
import { createRequestContext } from "../src/services/request-context.js";
import { createWorkspaceSnapshot, hashBytes } from "../src/services/workspace.js";
import { createAngularFixture, type AngularFixture } from "./helpers/angular-fixture.js";
import { createProjectFixture, type ProjectFixture } from "./helpers/project-fixture.js";

/**
 * Frozen oracle of the plan-hash layout. It is deliberately a separate copy of the production
 * recipe: the operation seams must not move a single byte of it for the existing kinds.
 */
function oraclePlanHash(record: PersistedOperationRecord, version: 2 | 3): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        version,
        operation_id: record.operation_id,
        kind: record.kind,
        project_root: record.project_root,
        created_at: record.created_at,
        expires_at: record.expires_at,
        reference_count: record.reference_count,
        workspace_hash: record.workspace_hash,
        post_workspace_hash: record.post_workspace_hash,
        workspace_file_count: record.workspace_file_count,
        diagnostics: record.diagnostics,
        allow_new_errors: record.allow_new_errors,
        blocked: record.blocked,
        ...(version === 3
          ? {
              template_diagnostics: {
                status: record.template_diagnostics?.status,
                ...(record.template_diagnostics?.status === "completed"
                  ? {}
                  : { reason: (record.template_diagnostics as { reason?: string }).reason }),
                added: record.template_diagnostics?.added,
                removed: record.template_diagnostics?.removed,
                addedErrors: record.template_diagnostics?.addedErrors,
              },
              block_on_template_errors: record.block_on_template_errors,
            }
          : {}),
        files: record.files.map((file) => ({
          file: file.file,
          original_hash: file.original_hash,
          updated_hash: file.updated_hash,
          mode: file.mode,
        })),
      }),
    )
    .digest("hex");
}

const fixtures: ProjectFixture[] = [];

afterEach(async () => {
  clearOperationsForTests();
  clearProjectSessions();
  await Promise.all(fixtures.splice(0).map((fixture) => fixture.cleanup()));
});

async function plainFixture(): Promise<ProjectFixture> {
  const fixture = await createProjectFixture({
    "src/value.ts":
      "export function formatValue(value: number): string { return String(value); }\n",
    "src/use.ts":
      'import { formatValue } from "./value.js";\nexport const result = formatValue(42);\n',
  });
  fixtures.push(fixture);
  return fixture;
}

const COMPONENT_TS = [
  'import { Component } from "@angular/core";',
  '@Component({ selector: "app-a", templateUrl: "./a.component.html" })',
  "export class AComponent {",
  '  title = "x";',
  "}",
  "",
].join("\n");

async function templateRename(): Promise<{ fixture: AngularFixture; prepared: PreparedOperation }> {
  const fixture = await createAngularFixture(
    { "src/a.component.ts": COMPONENT_TS, "src/a.component.html": "<h1>{{ title }}</h1>\n" },
    { compiler: null },
  );
  fixtures.push(fixture);
  const html = path.join(fixture.root, "src/a.component.html");
  const bytes = await readFile(html);
  const text = new TextDecoder().decode(bytes);
  const edits: AuxiliaryEdit[] = [...text.matchAll(/title/gu)].map((match) => ({
    absolutePath: html,
    start: match.index,
    end: match.index + "title".length,
    newText: "heading",
    expectedHash: hashBytes(bytes),
  }));
  const prepared = await createPlan(
    fixture.root,
    "rename_symbol",
    false,
    async (context) => {
      const node = findDeclarationByName(
        getSourceFileOrThrow(context.project, "src/a.component.ts"),
        "AComponent.title",
      );
      (node as unknown as { rename(name: string): void }).rename("heading");
      return { referenceCount: 2, auxiliaryEdits: edits };
    },
    createRequestContext(),
  );
  return { fixture, prepared };
}

function expectPinnedHashes(
  prepared: PreparedOperation,
  expectedWorkspaceHash: string,
  version: 2 | 3,
): PersistedOperationRecord {
  const record = exportOperationRecord(prepared.operation_id);
  expect(record.workspace_hash).toBe(expectedWorkspaceHash);
  expect(record.plan_hash).toBe(oraclePlanHash(record, version));
  expect(prepared.plan_hash).toBe(record.plan_hash);
  return record;
}

describe("plan hashes of the existing kinds stay byte-identical", () => {
  it("rename_symbol without template edits hashes as v2", async () => {
    const fixture = await plainFixture();
    const before = createWorkspaceSnapshot(createFreshProject(fixture.root)).digest;
    const prepared = await prepareRename({
      projectRoot: fixture.root,
      filePath: "src/value.ts",
      symbolPath: "formatValue",
      newName: "renderValue",
    });

    expectPinnedHashes(prepared, before, 2);
    expect(prepared).not.toHaveProperty("template_diagnostics");
  });

  it("rename_symbol with template edits hashes as v3", async () => {
    const { fixture, prepared } = await templateRename();
    const record = exportOperationRecord(prepared.operation_id);

    expect(record.template_diagnostics?.status).toBe("unavailable");
    expect(record.plan_hash).toBe(oraclePlanHash(record, 3));
    expect(record.files.map((file) => file.file)).toEqual([
      "src/a.component.html",
      "src/a.component.ts",
    ]);
    expect(fixture.root).toBe(record.project_root);
  });

  it("replace_symbol_body hashes as v2", async () => {
    const fixture = await plainFixture();
    const before = createWorkspaceSnapshot(createFreshProject(fixture.root)).digest;
    const prepared = await prepareReplaceBody({
      projectRoot: fixture.root,
      filePath: "src/value.ts",
      symbolPath: "formatValue",
      newBody: "return `v:${value}`;",
    });

    expectPinnedHashes(prepared, before, 2);
  });

  it("scaffold_class hashes as v2 and applies to a created file", async () => {
    const fixture = await plainFixture();
    const before = createWorkspaceSnapshot(createFreshProject(fixture.root)).digest;
    const { operation } = await prepareScaffoldClass({
      projectRoot: fixture.root,
      filePath: "src/user-service.ts",
      spec: {
        className: "UserService",
        imports: [],
        implements: [],
        decorators: [],
        constructorParams: [],
        properties: [],
        methods: [{ name: "findUser", isAsync: false, params: [], returnType: "string" }],
      },
    });

    expectPinnedHashes(operation, before, 2);
    const applied = await applyOperation(operation.operation_id, operation.plan_hash);
    expect(applied).toMatchObject({ status: "applied", idempotent_replay: false });
  });
});

describe("the workspace hash check at apply is unchanged without pinned files", () => {
  it("applies, replays, and recovers an imported record through post_workspace_hash", async () => {
    const fixture = await plainFixture();
    const prepared = await prepareReplaceBody({
      projectRoot: fixture.root,
      filePath: "src/value.ts",
      symbolPath: "formatValue",
      newBody: "return `v:${value}`;",
    });
    const persisted = exportOperationRecord(prepared.operation_id);

    const first = await applyOperation(prepared.operation_id, prepared.plan_hash);
    const replay = await applyOperation(prepared.operation_id, prepared.plan_hash);
    expect(first.idempotent_replay).toBe(false);
    expect(replay.idempotent_replay).toBe(true);

    clearOperationsForTests();
    importOperationRecord(persisted, prepared.plan_hash);
    const recovered = await applyOperation(prepared.operation_id, prepared.plan_hash);
    expect(recovered.idempotent_replay).toBe(true);
    expect(await fixture.read("src/value.ts")).toContain("v:${value}");
  });

  it("refuses a plan whose workspace drifted, writing nothing", async () => {
    const fixture = await plainFixture();
    const prepared = await prepareReplaceBody({
      projectRoot: fixture.root,
      filePath: "src/value.ts",
      symbolPath: "formatValue",
      newBody: "return 'a';",
    });
    await fixture.write("src/use.ts", "export const drifted = 1;\n");

    await expect(applyOperation(prepared.operation_id, prepared.plan_hash)).rejects.toThrow(
      /changed|stale|conflict/i,
    );
    expect(await fixture.read("src/value.ts")).toContain("String(value)");
  });
});
