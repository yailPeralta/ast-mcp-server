import { describe, expect, it } from "vitest";
import { createServer } from "../src/server.js";
import { clearProjectSessions } from "../src/services/project.js";
// @ts-expect-error The benchmark is intentionally shipped as a standalone ESM script.
const benchmark = await import("../scripts/benchmark-conflicts.mjs");
const { SCENARIOS, SYNTHETIC_SCENARIOS, runConflictBenchmark } = benchmark;

describe("conflict token A/B benchmark", () => {
  // Shape only: no timing and no savings threshold, so the suite does not depend on the machine.
  it("reports one labelled whole-file-read vs tool-payload row per committed golden", async () => {
    const report = await runConflictBenchmark({ createServer, clearProjectSessions });

    expect(report.estimator).toBe("gpt-tokenizer o200k_base");
    expect(report.rows.map((row: { scenario: string }) => row.scenario)).toEqual([...SCENARIOS]);
    expect([...SCENARIOS]).toEqual([
      "merge",
      "rebase",
      "cherry-pick",
      "revert",
      "crlf",
      "marker-size-9",
      "zdiff3",
    ]);
    for (const row of report.rows) {
      expect(row.source).toBe("golden");
      expect(row.hunks).toBeGreaterThan(0);
      for (const side of [row.whole_file_read, row.get_conflicts_payload]) {
        expect(side.bytes).toBeGreaterThan(0);
        expect(side.tokens).toBeGreaterThan(0);
      }
      expect(typeof row.token_delta_percent).toBe("number");
    }
  });

  // The goldens are tiny, so the large-file regime is generated rather than committed.
  it("reports one row per generated large-file scenario with the requested shape", async () => {
    const report = await runConflictBenchmark({ createServer, clearProjectSessions });

    expect(SYNTHETIC_SCENARIOS.length).toBeGreaterThan(0);
    expect(report.synthetic_rows.map((row: { scenario: string }) => row.scenario)).toEqual(
      SYNTHETIC_SCENARIOS.map((scenario: { scenario: string }) => scenario.scenario),
    );
    for (const [index, row] of report.synthetic_rows.entries()) {
      const { lines, hunks } = SYNTHETIC_SCENARIOS[index];
      expect(row.source).toBe("synthetic");
      expect(row.file_lines).toBe(lines);
      expect(row.hunks).toBe(hunks);
      expect(row.whole_file_read.tokens).toBeGreaterThan(0);
      expect(row.get_conflicts_payload.tokens).toBeGreaterThan(0);
      expect(typeof row.token_delta_percent).toBe("number");
    }
  });
});
