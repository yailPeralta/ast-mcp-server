import { describe, expect, it } from "vitest";
import {
  ConflictResolutionError,
  parseConflicts,
  resolveHunks,
  type ConflictChoice,
  type ConflictHunk,
  type HunkPick,
} from "../src/services/git-conflict-markers.js";

function hunksOf(text: string): readonly ConflictHunk[] {
  const parsed = parseConflicts(text, "a.ts");
  if (parsed.status !== "conflicted") throw new Error(`expected conflicted, got ${parsed.status}`);
  return parsed.hunks;
}

function resolveAll(text: string, pick: HunkPick): string {
  const hunks = hunksOf(text);
  return resolveHunks(text, hunks, new Map(hunks.map((h) => [h.id, pick])));
}

function codeOf(run: () => unknown): string | undefined {
  try {
    run();
  } catch (error) {
    return error instanceof ConflictResolutionError ? error.code : `other:${String(error)}`;
  }
  return undefined;
}

const MERGE = "pre\n<<<<<<< HEAD\nA\n=======\nB\n>>>>>>> feature\npost\n";
const DIFF3 = "<<<<<<< HEAD\nA\n||||||| base\nO\n=======\nB\n>>>>>>> feature\n";
const TWO =
  "a\n<<<<<<< HEAD\nA1\n=======\nB1\n>>>>>>> x\nmid\n<<<<<<< HEAD\nA2\n=======\nB2\n>>>>>>> x\nz\n";

describe("resolveHunks choices", () => {
  const expected: Record<Exclude<ConflictChoice, "custom">, string> = {
    current: "pre\nA\npost\n",
    incoming: "pre\nB\npost\n",
    both_current_first: "pre\nA\nB\npost\n",
    both_incoming_first: "pre\nB\nA\npost\n",
  };

  for (const [choice, result] of Object.entries(expected)) {
    it(`applies ${choice} and removes every marker`, () => {
      expect(resolveAll(MERGE, { choice: choice as Exclude<ConflictChoice, "custom"> })).toBe(
        result,
      );
    });
  }

  it("drops the base section of a diff3 hunk", () => {
    expect(resolveAll(DIFF3, { choice: "both_incoming_first" })).toBe("B\nA\n");
  });

  it("resolves several hunks and keeps the text between them", () => {
    const hunks = hunksOf(TWO);
    const picks = new Map<string, HunkPick>([
      [hunks[0]!.id, { choice: "incoming" }],
      [hunks[1]!.id, { choice: "current" }],
    ]);
    expect(resolveHunks(TWO, hunks, picks)).toBe("a\nB1\nmid\nA2\nz\n");
  });

  it("normalizes custom text to the hunk EOL with a single trailing EOL", () => {
    expect(resolveAll(MERGE, { choice: "custom", text: "x\r\ny" })).toBe("pre\nx\ny\npost\n");
    const crlf = "p\r\n<<<<<<< HEAD\r\nA\r\n=======\r\nB\r\n>>>>>>> f\r\nq\r\n";
    expect(resolveAll(crlf, { choice: "custom", text: "x\ny\n" })).toBe("p\r\nx\r\ny\r\nq\r\n");
  });

  it("treats empty custom text as deleting the region", () => {
    expect(resolveAll(MERGE, { choice: "custom", text: "" })).toBe("pre\npost\n");
  });
});

describe("resolveHunks confinement", () => {
  it("keeps bytes between hunks identical, CRLF included", () => {
    const text =
      "a\r\n<<<<<<< H\r\nA\r\n=======\r\nB\r\n>>>>>>> x\r\nmid\r\n\n<<<<<<< H\r\nC\r\n=======\r\nD\r\n>>>>>>> x\r\nz";
    const hunks = hunksOf(text);
    const out = resolveHunks(
      text,
      hunks,
      new Map(hunks.map((h) => [h.id, { choice: "current" } as HunkPick])),
    );
    expect(out).toBe("a\r\nA\r\nmid\r\n\nC\r\nz");
  });

  it("throws confinement_violation when a hunk reaches outside its marker block", () => {
    const hunks = hunksOf(MERGE);
    const h = hunks[0]!;
    const forged: ConflictHunk = { ...h, end: h.end + 2 };
    const picks = new Map<string, HunkPick>([[h.id, { choice: "current" }]]);
    expect(codeOf(() => resolveHunks(MERGE, [forged], picks))).toBe("confinement_violation");
  });
});

describe("resolveHunks markers", () => {
  it("rejects a lone marker line of the hunk size in custom text", () => {
    for (const marker of ["=======", "<<<<<<< x", ">>>>>>>", "||||||| b"]) {
      const text = `ok\n${marker}\nmore`;
      expect(codeOf(() => resolveAll(MERGE, { choice: "custom", text }))).toBe(
        "marker_in_replacement",
      );
    }
  });

  it("allows shorter or indented marker-like lines and honours a larger hunk size", () => {
    expect(resolveAll(MERGE, { choice: "custom", text: "======\n  =======\n" })).toBe(
      "pre\n======\n  =======\npost\n",
    );
    const nine = "<<<<<<<<< H\nA\n=========\nB\n>>>>>>>>> x\n";
    expect(resolveAll(nine, { choice: "custom", text: "=======\n" })).toBe("=======\n");
    expect(codeOf(() => resolveAll(nine, { choice: "custom", text: "=========\n" }))).toBe(
      "marker_in_replacement",
    );
  });

  it("throws residual_conflict when a hunk is left unresolved", () => {
    const hunks = hunksOf(TWO);
    const picks = new Map<string, HunkPick>([[hunks[0]!.id, { choice: "current" }]]);
    expect(codeOf(() => resolveHunks(TWO, hunks, picks))).toBe("residual_conflict");
  });

  it("throws residual_conflict when a picked side carries a larger marker block", () => {
    const text = "<<<<<<< H\n<<<<<<<<< i\nX\n=========\nY\n>>>>>>>>> i\n=======\nB\n>>>>>>> x\n";
    expect(codeOf(() => resolveAll(text, { choice: "current" }))).toBe("residual_conflict");
  });
});
