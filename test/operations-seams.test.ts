import { readFile, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as typecheck from "../src/services/angular-template-typecheck.js";
import { templatesOwnedBy } from "../src/services/angular-templates.js";
import {
  applyOperation,
  clearOperationsForTests,
  createPlan,
  exportOperationRecord,
  importOperationRecord,
  type AuxiliaryEdit,
  type PlanMutation,
} from "../src/services/operations.js";
import { clearProjectSessions, createFreshProject } from "../src/services/project.js";
import { createRequestContext } from "../src/services/request-context.js";
import {
  createWorkspaceSnapshot,
  hashBytes,
  hashWorkspaceFiles,
} from "../src/services/workspace.js";
import { createAngularFixture, type AngularFixture } from "./helpers/angular-fixture.js";
import { createProjectFixture, type ProjectFixture } from "./helpers/project-fixture.js";

const fixtures: ProjectFixture[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  clearOperationsForTests();
  clearProjectSessions();
  await Promise.all(fixtures.splice(0).map((fixture) => fixture.cleanup()));
});

const PACKAGE_JSON = '{\n  "name": "demo"\n}\n';

async function jsonFixture(): Promise<{ fixture: ProjectFixture; pkg: string }> {
  const fixture = await createProjectFixture({
    "src/a.ts": "export const a = 1;\n",
    "data/package.json": PACKAGE_JSON,
  });
  fixtures.push(fixture);
  return { fixture, pkg: await realpath(path.join(fixture.root, "data/package.json")) };
}

function renameJsonName(pkg: string, bytes: Buffer): AuxiliaryEdit {
  const start = PACKAGE_JSON.indexOf("demo");
  return {
    absolutePath: pkg,
    start,
    end: start + 4,
    newText: "renamed",
    expectedHash: hashBytes(bytes),
  };
}

function planWithPin(
  fixture: ProjectFixture,
  pkg: string,
  mutate: (edit: AuxiliaryEdit) => Promise<PlanMutation> | PlanMutation = (edit) => ({
    referenceCount: 1,
    auxiliaryEdits: [edit],
  }),
  events: string[] = [],
) {
  return createPlan(
    fixture.root,
    "replace_symbol_body",
    false,
    async () => {
      events.push("mutate");
      return mutate(renameJsonName(pkg, await readFile(pkg)));
    },
    createRequestContext(),
    {
      pinFiles: async () => {
        events.push("pin");
        return [pkg];
      },
    },
  );
}

describe("PlanOptions.pinFiles", () => {
  it("refuses a file outside the snapshot when it is not pinned", async () => {
    const { fixture, pkg } = await jsonFixture();
    const bytes = await readFile(pkg);

    await expect(
      createPlan(
        fixture.root,
        "replace_symbol_body",
        false,
        async () => ({ referenceCount: 1, auxiliaryEdits: [renameJsonName(pkg, bytes)] }),
        createRequestContext(),
      ),
    ).rejects.toThrow(/missing from the workspace snapshot/);
  });

  it("merges pinned files into the before and after workspace hashes", async () => {
    const { fixture, pkg } = await jsonFixture();
    const snapshot = createWorkspaceSnapshot(createFreshProject(fixture.root));
    expect(snapshot.files.has(pkg)).toBe(false);
    const originalHash = hashBytes(await readFile(pkg));

    const prepared = await planWithPin(fixture, pkg);

    const record = exportOperationRecord(prepared.operation_id);
    const updatedHash = record.files.find(
      (file) => file.file === "data/package.json",
    )!.updated_hash;
    expect(record.workspace_hash).toBe(
      hashWorkspaceFiles(new Map([...snapshot.files, [pkg, originalHash]])),
    );
    expect(record.post_workspace_hash).toBe(
      hashWorkspaceFiles(new Map([...snapshot.files, [pkg, updatedHash]])),
    );
    expect(record.workspace_file_count).toBe(snapshot.fileCount + 1);
    expect(prepared.affected_files.map((file) => file.file)).toEqual(["data/package.json"]);
  });

  it("runs inside the project lock and before the mutation", async () => {
    const { fixture, pkg } = await jsonFixture();
    const events: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const first = planWithPin(
      fixture,
      pkg,
      async (edit) => {
        await gate;
        return { referenceCount: 1, auxiliaryEdits: [edit] };
      },
      events,
    );
    await vi.waitFor(() => expect(events).toEqual(["pin", "mutate"]), { timeout: 20_000 });
    const second = planWithPin(fixture, pkg, undefined, events).catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(events).toEqual(["pin", "mutate"]);

    release();
    await first;
    await second;
    expect(events.slice(0, 3)).toEqual(["pin", "mutate", "pin"]);
  });

  it("detects a pinned file that drifts while the plan is prepared", async () => {
    const { fixture, pkg } = await jsonFixture();

    await expect(
      planWithPin(fixture, pkg, async (edit) => {
        await writeFile(pkg, '{\n  "name": "other!"\n}\n');
        return { referenceCount: 1, auxiliaryEdits: [edit] };
      }),
    ).rejects.toThrow(/Workspace changed while the operation was being prepared/);
  });
});

describe("currentWorkspaceHash with pinned files", () => {
  it("applies and replays a plan whose file lives outside the snapshot", async () => {
    const { fixture, pkg } = await jsonFixture();
    const prepared = await planWithPin(fixture, pkg);
    const persisted = exportOperationRecord(prepared.operation_id);

    const applied = await applyOperation(prepared.operation_id, prepared.plan_hash);
    expect(applied.idempotent_replay).toBe(false);
    expect(await readFile(pkg, "utf8")).toContain("renamed");

    clearOperationsForTests();
    importOperationRecord(persisted, prepared.plan_hash);
    const recovered = await applyOperation(prepared.operation_id, prepared.plan_hash);
    expect(recovered.idempotent_replay).toBe(true);
  });

  it("refuses to apply after the pinned file drifted, writing nothing", async () => {
    const { fixture, pkg } = await jsonFixture();
    const prepared = await planWithPin(fixture, pkg);
    await writeFile(pkg, '{\n  "name": "edited"\n}\n');

    await expect(applyOperation(prepared.operation_id, prepared.plan_hash)).rejects.toThrow(
      /changed|stale|conflict/i,
    );
    expect(await readFile(pkg, "utf8")).toBe('{\n  "name": "edited"\n}\n');
  });
});

const COMPONENT_TS = [
  'import { Component } from "@angular/core";',
  '@Component({ selector: "app-a", templateUrl: "./a.component.html" })',
  "export class AComponent {",
  '  title = "x";',
  "}",
  "",
].join("\n");
const TEMPLATE_HTML = "<h1>{{ title }}</h1>\n";
const unavailable: typecheck.TemplateDiagnostics = {
  status: "unavailable",
  reason: "compiler_cli_missing",
  added: [],
  removed: [],
  addedErrors: [],
};

async function angularFixture(files: Record<string, string> = {}): Promise<AngularFixture> {
  const fixture = await createAngularFixture(
    { "src/a.component.ts": COMPONENT_TS, "src/a.component.html": TEMPLATE_HTML, ...files },
    { compiler: null },
  );
  fixtures.push(fixture);
  return fixture;
}

function tsOnlyPlan(fixture: AngularFixture, templateScope?: readonly string[]) {
  return createPlan(
    fixture.root,
    "replace_symbol_body",
    false,
    async (context) => {
      const sourceFile = context.project.getSourceFileOrThrow(
        path.join(fixture.root, "src/a.component.ts"),
      );
      sourceFile.addStatements("export const added = 1;");
      return { referenceCount: 0, ...(templateScope === undefined ? {} : { templateScope }) };
    },
    createRequestContext(),
  );
}

describe("PlanMutation.templateScope", () => {
  it("runs the template check for a TypeScript-only plan when the scope is non-empty", async () => {
    const fixture = await angularFixture();
    const html = path.join(fixture.root, "src/a.component.html");
    const check = vi.spyOn(typecheck, "checkTemplateTypes").mockResolvedValue(unavailable);

    const prepared = await tsOnlyPlan(fixture, [html]);

    expect(check).toHaveBeenCalledTimes(1);
    const [input] = check.mock.calls[0]!;
    expect(input.templates).toEqual([html]);
    expect(input.changes.map((change) => change.file)).toEqual([
      path.join("src", "a.component.ts"),
    ]);
    expect(prepared.template_diagnostics).toEqual(unavailable);
    expect(exportOperationRecord(prepared.operation_id).block_on_template_errors).toBe(false);
  });

  it("does not run the check for an empty or absent scope on a non-rename kind", async () => {
    const fixture = await angularFixture();
    const check = vi.spyOn(typecheck, "checkTemplateTypes").mockResolvedValue(unavailable);

    const empty = await tsOnlyPlan(fixture, []);
    clearOperationsForTests();
    const absent = await tsOnlyPlan(fixture);

    expect(check).not.toHaveBeenCalled();
    expect(empty).not.toHaveProperty("template_diagnostics");
    expect(absent).not.toHaveProperty("template_diagnostics");
  });

  it("keeps a rename's checked templates equal to its edited templates", async () => {
    const fixture = await angularFixture();
    const html = path.join(fixture.root, "src/a.component.html");
    const bytes = await readFile(html);
    const start = TEMPLATE_HTML.indexOf("title");
    const check = vi.spyOn(typecheck, "checkTemplateTypes").mockResolvedValue(unavailable);

    await createPlan(
      fixture.root,
      "rename_symbol",
      false,
      async () => ({
        referenceCount: 1,
        auxiliaryEdits: [
          {
            absolutePath: html,
            start,
            end: start + 5,
            newText: "heading",
            expectedHash: hashBytes(bytes),
          },
        ],
      }),
      createRequestContext(),
    );

    expect(check.mock.calls[0]![0].templates).toEqual([html]);
  });
});

describe("templatesOwnedBy", () => {
  it("returns the external templates of components declared in the given files", async () => {
    const fixture = await angularFixture({
      "src/b.component.ts": COMPONENT_TS.replace("AComponent", "BComponent").replace(
        "a.component.html",
        "b.component.html",
      ),
      "src/b.component.html": "<p>b</p>\n",
    });
    const context = createFreshProject(fixture.root);
    const a = await realpath(path.join(fixture.root, "src/a.component.ts"));
    const b = await realpath(path.join(fixture.root, "src/b.component.ts"));
    const owned = (files: string[]) =>
      templatesOwnedBy(files, context).map((p) => path.basename(p));

    expect(owned([a])).toEqual(["a.component.html"]);
    expect(owned([a, b]).sort()).toEqual(["a.component.html", "b.component.html"]);
    expect(owned([path.join(fixture.root, "src/missing.ts")])).toEqual([]);
  });

  it("does not resolve a templateUrl that exists only on the incoming side of a conflict", async () => {
    const conflicted = [
      'import { Component } from "@angular/core";',
      "@Component({",
      '  selector: "app-a",',
      "<<<<<<< HEAD",
      "=======",
      '  templateUrl: "./b.component.html",',
      ">>>>>>> feature",
      "})",
      "export class AComponent {}",
      "",
    ].join("\n");
    const fixture = await angularFixture({
      "src/a.component.ts": conflicted,
      "src/b.component.html": "<p>b</p>\n",
    });
    const context = createFreshProject(fixture.root);
    const a = await realpath(path.join(fixture.root, "src/a.component.ts"));

    expect(templatesOwnedBy([a], context)).toEqual([]);
  });
  it("resolves only the current side's templateUrl when both sides declare one", async () => {
    const conflicted = [
      'import { Component } from "@angular/core";',
      "@Component({",
      '  selector: "app-a",',
      "<<<<<<< HEAD",
      '  templateUrl: "./a.component.html",',
      "=======",
      '  templateUrl: "./b.component.html",',
      ">>>>>>> feature",
      "})",
      "export class AComponent {}",
      "",
    ].join("\n");
    const fixture = await angularFixture({
      "src/a.component.ts": conflicted,
      "src/b.component.html": "<p>b</p>\n",
    });
    const context = createFreshProject(fixture.root);
    const a = await realpath(path.join(fixture.root, "src/a.component.ts"));

    expect(templatesOwnedBy([a], context).map((p) => path.basename(p))).toEqual([
      "a.component.html",
    ]);
  });
});
