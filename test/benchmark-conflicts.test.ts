import { describe, expect, it } from "vitest";
import { createServer } from "../src/server.js";
import { clearProjectSessions } from "../src/services/project.js";
// @ts-expect-error The benchmark is intentionally shipped as a standalone ESM script.
const { SCENARIOS, runConflictBenchmark } = await import("../scripts/benchmark-conflicts.mjs");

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
      expect(row.hunks).toBeGreaterThan(0);
      for (const side of [row.whole_file_read, row.get_conflicts_payload]) {
        expect(side.bytes).toBeGreaterThan(0);
        expect(side.tokens).toBeGreaterThan(0);
      }
      expect(typeof row.token_delta_percent).toBe("number");
    }
  });
});
