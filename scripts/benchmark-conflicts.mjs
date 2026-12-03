#!/usr/bin/env node
// Token A/B for conflict inspection (#574).
//
//   yarn benchmark:conflicts
//   options: --json <file>
//
// Per committed conflict golden (test/fixtures/conflicts/<scenario>/file.txt), compares:
//   A. reading the whole conflicted file (the bytes an agent would load with a plain file read), and
//   B. the serialized `structuredContent` of one default `ast_get_conflicts` call over the same file.
// Tokens are estimated with gpt-tokenizer `o200k_base`, the estimator the other benchmarks use.
// An estimate, not a billed count. Negative savings are reported as they are. Run on demand only.
import { Buffer } from "node:buffer";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { countTokens } from "gpt-tokenizer";

const SELF = fileURLToPath(import.meta.url);
const repositoryRoot = path.resolve(path.dirname(SELF), "..");
const GOLDENS = path.join(repositoryRoot, "test/fixtures/conflicts");
export const SCENARIOS = Object.freeze([
  "merge",
  "rebase",
  "cherry-pick",
  "revert",
  "crlf",
  "marker-size-9",
  "zdiff3",
]);
const ESTIMATOR = "gpt-tokenizer o200k_base";

const measure = (text) => ({ bytes: Buffer.byteLength(text), tokens: countTokens(text) });

async function measureScenario(client, scenario) {
  const root = await mkdtemp(path.join(os.tmpdir(), "ast-conflict-ab-"));
  try {
    const file = await readFile(path.join(GOLDENS, scenario, "file.txt"), "utf8");
    await mkdir(path.join(root, "src"), { recursive: true });
    await writeFile(path.join(root, "tsconfig.json"), '{ "include": ["src"] }\n');
    await writeFile(path.join(root, "src/file.ts"), file);
    const result = await client.callTool({
      name: "ast_get_conflicts",
      arguments: { project_root: root },
    });
    if (result.isError === true || !result.structuredContent) {
      throw new Error(`${scenario} failed: ${JSON.stringify(result)}`);
    }
    const payload = result.structuredContent;
    const whole = measure(file);
    const tool = measure(JSON.stringify(payload));
    return {
      scenario,
      hunks: payload.hunks.length,
      whole_file_read: whole,
      get_conflicts_payload: tool,
      token_delta_percent: Number((((whole.tokens - tool.tokens) / whole.tokens) * 100).toFixed(1)),
    };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/** `token_delta_percent` > 0 means the tool payload is smaller than the whole-file read. */
export async function runConflictBenchmark({ createServer, clearProjectSessions }) {
  const client = new Client({ name: "benchmark-conflicts", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([createServer().connect(serverTransport), client.connect(clientTransport)]);
  try {
    const rows = [];
    for (const scenario of SCENARIOS) rows.push(await measureScenario(client, scenario));
    return { estimator: ESTIMATOR, rows };
  } finally {
    await client.close();
    clearProjectSessions();
  }
}

function toTable(report) {
  const lines = [
    "| scenario | hunks | file bytes | file tokens | payload bytes | payload tokens | token delta % |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: |",
  ];
  for (const r of report.rows) {
    lines.push(
      `| ${r.scenario} | ${r.hunks} | ${r.whole_file_read.bytes} | ${r.whole_file_read.tokens} | ${r.get_conflicts_payload.bytes} | ${r.get_conflicts_payload.tokens} | ${r.token_delta_percent} |`,
    );
  }
  return lines.join("\n");
}

async function main() {
  const jsonIndex = process.argv.indexOf("--json");
  const { createServer } = await import("../dist/server.js");
  const { clearProjectSessions } = await import("../dist/services/project.js");
  const report = await runConflictBenchmark({ createServer, clearProjectSessions });
  if (jsonIndex >= 0)
    await writeFile(
      path.resolve(process.argv[jsonIndex + 1]),
      `${JSON.stringify(report, null, 2)}\n`,
    );
  process.stdout.write(`Estimator: ${report.estimator}\n${toTable(report)}\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === SELF) {
  main().catch((error) => {
    process.stderr.write(`${error?.stack ?? error}\n`);
    process.exitCode = 2;
  });
}
