import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createServer } from "../src/server.js";
import { parseConflicts } from "../src/services/git-conflict-markers.js";
import { clearOperationsForTests } from "../src/services/operations.js";
import { clearProjectSessions } from "../src/services/project.js";
import { PreparedOperationOutputSchema } from "../src/tools/operation-schema.js";
import { createProjectFixture, type ProjectFixture } from "./helpers/project-fixture.js";

const TOOL = "ast_resolve_conflicts";
const CONFLICTED =
  "<<<<<<< HEAD\nexport const a = 1;\n=======\nexport const a = 2;\n>>>>>>> feature\n";
const PACKAGE_JSON =
  '{\n<<<<<<< HEAD\n  "name": "current",\n=======\n  "name": "incoming",\n>>>>>>> feature\n  "version": "1.0.0"\n}\n';

let client: Client;
let fixture: ProjectFixture;

beforeEach(async () => {
  fixture = await createProjectFixture({ "src/a.ts": CONFLICTED });
  client = new Client({ name: "resolve-conflicts-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([createServer().connect(serverTransport), client.connect(clientTransport)]);
});

afterEach(async () => {
  await client.close();
  await fixture.cleanup();
  clearOperationsForTests();
  clearProjectSessions();
  vi.restoreAllMocks();
});

function hunkIds(text: string, file: string): string[] {
  const parsed = parseConflicts(text, file);
  if (parsed.status !== "conflicted") throw new Error(`${file} has no conflicts`);
  return parsed.hunks.map((hunk) => hunk.id);
}

const call = (args: Record<string, unknown>) =>
  client.callTool({ name: TOOL, arguments: { project_root: fixture.root, ...args } });

const pick = (id: string, choice = "current") => ({ hunk_id: id, choice });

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

async function toolDefinition(name: string) {
  const tool = (await client.listTools()).tools.find((candidate) => candidate.name === name);
  expect(tool).toBeDefined();
  return tool!;
}

describe("ast_resolve_conflicts input contract", () => {
  it("publishes a strict nested input schema with bounded resolutions and false defaults", async () => {
    const schema = (await toolDefinition(TOOL)).inputSchema as Record<string, any>;

    expect(schema.additionalProperties).toBe(false);
    expect([...schema.required].sort()).toEqual(["project_root", "resolutions"]);
    expect(schema.properties.resolutions).toMatchObject({
      type: "array",
      minItems: 1,
      maxItems: 2000,
    });
    expect(schema.properties.resolutions.items.additionalProperties).toBe(false);
    expect(schema.properties.resolutions.items.properties.choice.enum).toEqual([
      "current",
      "incoming",
      "both_current_first",
      "both_incoming_first",
      "custom",
    ]);
    expect(schema.properties.allow_new_errors.default).toBe(false);
    expect(schema.properties.block_on_template_errors.default).toBe(false);
  });

  it("rejects an unknown top-level key and an unknown nested key", async () => {
    const [id] = hunkIds(CONFLICTED, "src/a.ts");

    const top = await call({ resolutions: [pick(id!)], surprise: true });
    const nested = await call({ resolutions: [{ ...pick(id!), surprise: true }] });

    for (const result of [top, nested]) {
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result.content)).toContain("Unrecognized key");
    }
  });

  it("rejects an empty or oversized resolutions array and an unknown choice", async () => {
    const [id] = hunkIds(CONFLICTED, "src/a.ts");

    const empty = await call({ resolutions: [] });
    const oversized = await call({ resolutions: Array.from({ length: 2001 }, () => pick(id!)) });
    const unknown = await call({ resolutions: [pick(id!, "merge_all")] });

    for (const result of [empty, oversized, unknown]) expect(result.isError).toBe(true);
  });
});

describe("ast_resolve_conflicts prepare", () => {
  it("prepares a resolve_conflicts plan with per-file checks and writes nothing", async () => {
    const digest = treeDigest(fixture.root);
    const [id] = hunkIds(CONFLICTED, "src/a.ts");

    const result = await call({ resolutions: [pick(id!)] });

    expect(result.isError).not.toBe(true);
    const output = result.structuredContent as Record<string, any>;
    expect(output).toMatchObject({ kind: "resolve_conflicts", status: "prepared", blocked: false });
    expect(output.plan_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(output.resolution.files).toEqual([
      {
        file: "src/a.ts",
        hunks_resolved: 1,
        checks: [
          { gate: "typescript_diagnostics", strength: "compiler" },
          { gate: "byte_confinement", strength: "structural" },
        ],
      },
    ]);
    expect(treeDigest(fixture.root)).toBe(digest);
  });

  it("reports the strength of every gate for a mixed TypeScript and JSON plan", async () => {
    await fixture.write("package.json", PACKAGE_JSON);
    const resolutions = [
      pick(hunkIds(CONFLICTED, "src/a.ts")[0]!),
      pick(hunkIds(PACKAGE_JSON, "package.json")[0]!, "incoming"),
    ];

    const result = await call({ resolutions });

    expect(result.isError).not.toBe(true);
    const files = (result.structuredContent as Record<string, any>).resolution.files;
    expect(files.map((file: { file: string }) => file.file)).toEqual(["package.json", "src/a.ts"]);
    expect(files[0].checks).toEqual([
      { gate: "json_parse", strength: "syntax_only" },
      { gate: "byte_confinement", strength: "structural" },
    ]);
    expect(files[1].checks[0]).toEqual({ gate: "typescript_diagnostics", strength: "compiler" });
  });

  it("errors with the existing codes for a missing root, a stale hunk and a partial plan", async () => {
    const [id] = hunkIds(CONFLICTED, "src/a.ts");

    expect(
      errorCode(
        await call({ project_root: path.join(fixture.root, "nope"), resolutions: [pick(id!)] }),
      ),
    ).toBe("PROJECT_NOT_FOUND");
    const missing = await client.callTool({
      name: TOOL,
      arguments: { resolutions: [pick(id!)] },
    });
    expect(missing.isError).toBe(true);
    expect(errorCode(await call({ resolutions: [pick("0".repeat(16))] }))).toBe("STALE_WORKSPACE");

    await fixture.write(
      "src/b.ts",
      "<<<<<<< HEAD\nexport const b = 1;\n=======\nexport const b = 2;\n>>>>>>> feature\n",
    );
    expect(errorCode(await call({ resolutions: [pick(id!)] }))).toBe("MUTATION_BLOCKED");
  });
});

describe("shared prepared-operation contracts", () => {
  it("keeps the shared kind enum and the three existing prepare outputs on their own kinds", async () => {
    expect(PreparedOperationOutputSchema.shape.kind.options).toEqual([
      "rename_symbol",
      "replace_symbol_body",
      "scaffold_class",
    ]);
    for (const name of ["ast_rename_symbol", "ast_replace_symbol_body", "ast_scaffold_class"]) {
      const output = (await toolDefinition(name)).outputSchema as Record<string, any>;
      expect(output.properties.kind.enum, name).toEqual([
        "rename_symbol",
        "replace_symbol_body",
        "scaffold_class",
      ]);
      expect(output.properties, name).not.toHaveProperty("resolution");
    }
    const resolve = (await toolDefinition(TOOL)).outputSchema as Record<string, any>;
    expect(resolve.properties.kind).toMatchObject({ const: "resolve_conflicts" });
    expect(resolve.properties).toHaveProperty("resolution");
  });
});
