import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  classifyHunk,
  parseConflicts,
  type ConflictHunk,
  type ConflictParse,
} from "../src/services/git-conflict-markers.js";

function hunksOf(text: string, file = "a.ts"): readonly ConflictHunk[] {
  const parsed = parseConflicts(text, file);
  if (parsed.status !== "conflicted") throw new Error(`expected conflicted, got ${parsed.status}`);
  return parsed.hunks;
}

const MERGE = "pre\n<<<<<<< HEAD\nA\n=======\nB\n>>>>>>> feature\npost\n";
const DIFF3 = "<<<<<<< HEAD\nA\n||||||| base\nO\n=======\nB\n>>>>>>> feature\n";

describe("parseConflicts grammar", () => {
  it("reports clean text without markers", () => {
    expect(parseConflicts("a\nb\n", "a.ts")).toEqual({ status: "clean" });
    expect(parseConflicts("", "a.ts")).toEqual({ status: "clean" });
  });

  it("parses a merge-style hunk with offsets and lines", () => {
    const [h] = hunksOf(MERGE);
    expect(h).toBeDefined();
    expect(MERGE.slice(h!.start, h!.end)).toBe("<<<<<<< HEAD\nA\n=======\nB\n>>>>>>> feature\n");
    expect(MERGE.slice(h!.current.start, h!.current.end)).toBe("A\n");
    expect(MERGE.slice(h!.incoming.start, h!.incoming.end)).toBe("B\n");
    expect(h!.base).toBeUndefined();
    expect(h!.style).toBe("merge");
    expect([h!.lineStart, h!.lineEnd]).toEqual([2, 6]);
    expect(h!.current.label).toBe("HEAD");
    expect(h!.incoming.label).toBe("feature");
    expect([h!.markerSize, h!.eol]).toEqual([7, "\n"]);
  });

  it("parses a diff3 hunk with a base side", () => {
    const [h] = hunksOf(DIFF3);
    expect(h!.style).toBe("diff3");
    expect(DIFF3.slice(h!.base!.start, h!.base!.end)).toBe("O\n");
    expect(h!.base!.label).toBe("base");
  });

  it("supports marker size 9 and CRLF, treating 7-char lines inside as content", () => {
    const t = "<<<<<<<<< HEAD\r\nA\r\n=======\r\n=========\r\nB\r\n>>>>>>>>> x\r\nz\r\n";
    const [h] = hunksOf(t);
    expect(h!.markerSize).toBe(9);
    expect(h!.eol).toBe("\r\n");
    expect(t.slice(h!.current.start, h!.current.end)).toBe("A\r\n=======\r\n");
    expect(t.slice(h!.incoming.start, h!.incoming.end)).toBe("B\r\n");
  });

  it("keeps a BOM outside the first hunk", () => {
    const t = "﻿" + MERGE.slice(4);
    const [h] = hunksOf(t);
    expect(h!.start).toBe(1);
    expect(h!.lineStart).toBe(1);
  });

  it("handles a closer at EOF without a newline and empty sides", () => {
    const t = "<<<<<<< HEAD\n=======\n>>>>>>> x";
    const [h] = hunksOf(t);
    expect(t.slice(h!.start, h!.end)).toBe(t);
    expect(h!.current.start).toBe(h!.current.end);
    expect(h!.incoming.start).toBe(h!.incoming.end);
  });

  it("accepts markers with no label", () => {
    const [h] = hunksOf("<<<<<<<\nA\n=======\nB\n>>>>>>>\n");
    expect(h!.current.label).toBe("");
  });

  it("ignores stray separators, closers, indented and non-marker lines", () => {
    expect(parseConflicts("Title\n=======\nx\n", "a.md")).toEqual({ status: "clean" });
    expect(parseConflicts("x\n>>>>>>> y\n", "a.md")).toEqual({ status: "clean" });
    expect(parseConflicts(" <<<<<<< HEAD\nA\n =======\nB\n >>>>>>> x\n", "a.ts")).toEqual({
      status: "clean",
    });
    expect(parseConflicts("<<<<<<<HEAD\nA\n=======\nB\n>>>>>>> x\n", "a.ts")).toEqual({
      status: "clean",
    });
  });

  it("sanitizes labels to 80 safe characters", () => {
    const long = "x".repeat(200);
    const [h] = hunksOf(`<<<<<<< a\tb\u0007${long}\nA\n=======\nB\n>>>>>>> ok\n`);
    expect(h!.current.label.length).toBe(80);
    expect(h!.current.label.startsWith("a b ")).toBe(true);
    expect(/\p{Cc}/u.test(h!.current.label)).toBe(false);
  });

  it("parses several hunks in order", () => {
    const t = MERGE + "mid\n" + MERGE;
    const hs = hunksOf(t);
    expect(hs).toHaveLength(2);
    expect(hs[1]!.lineStart).toBe(10);
  });
});

describe("parseConflicts malformed input", () => {
  const cases: Array<[string, string, ConflictParse]> = [
    [
      "unclosed",
      "x\n<<<<<<< HEAD\nA\n=======\nB\n",
      { status: "malformed", line: 2, reason: "unclosed" },
    ],
    [
      "nested",
      "<<<<<<< HEAD\nA\n<<<<<<< again\nB\n=======\nC\n>>>>>>> x\n",
      { status: "malformed", line: 3, reason: "nested" },
    ],
    [
      "missing_separator",
      "<<<<<<< HEAD\nA\n>>>>>>> x\n",
      { status: "malformed", line: 3, reason: "missing_separator" },
    ],
    [
      "missing_separator after base",
      "<<<<<<< HEAD\nA\n||||||| b\nO\n>>>>>>> x\n",
      { status: "malformed", line: 5, reason: "missing_separator" },
    ],
  ];
  it.each(cases)("%s yields no partial hunks", (_name, text, expected) => {
    expect(parseConflicts(text, "a.ts")).toEqual(expected);
  });

  it("is malformed when a good hunk precedes a bad one", () => {
    expect(parseConflicts(MERGE + "<<<<<<< x\nA\n", "a.ts")).toEqual({
      status: "malformed",
      line: 8,
      reason: "unclosed",
    });
  });
});

describe("hunk ids", () => {
  it("is 16 lowercase hex and stable on rerun", () => {
    const a = hunksOf(MERGE)[0]!.id;
    expect(a).toMatch(/^[0-9a-f]{16}$/);
    expect(hunksOf(MERGE)[0]!.id).toBe(a);
  });

  it("matches the documented formula", async () => {
    const { createHash } = await import("node:crypto");
    const h = hunksOf(MERGE, "src/a.ts")[0]!;
    const text = MERGE.slice(h.start, h.end);
    const expected = createHash("sha256")
      .update(`ast-conflict-v1\0src/a.ts\0` + "0\0" + text, "utf8")
      .digest("hex")
      .slice(0, 16);
    expect(h.id).toBe(expected);
  });

  it("changes on an in-hunk edit and with the path", () => {
    const id = hunksOf(MERGE)[0]!.id;
    expect(hunksOf(MERGE.replace("A\n", "AA\n"))[0]!.id).not.toBe(id);
    expect(hunksOf(MERGE, "b.ts")[0]!.id).not.toBe(id);
  });

  it("is unchanged by outside edits or earlier hand resolution", () => {
    const two = MERGE + MERGE.replace("A", "C");
    const second = hunksOf(two)[1]!.id;
    expect(hunksOf("changed\n" + two)[1]!.id).toBe(second);
    const resolvedFirst = "A\n" + MERGE.replace("A", "C");
    expect(hunksOf(resolvedFirst)[0]!.id).toBe(second);
  });

  it("distinguishes byte-identical hunks through k", () => {
    const [a, b] = hunksOf(MERGE + MERGE);
    expect(a!.id).not.toBe(b!.id);
  });
});

describe("classifyHunk", () => {
  const ts = "typescript" as const;
  const cls = (text: string, syntax: Parameters<typeof classifyHunk>[2] = ts) =>
    classifyHunk(text, hunksOf(text)[0]!, syntax);
  const mk = (cur: string, inc: string, base?: string) =>
    `<<<<<<< HEAD\n${cur}${base === undefined ? "" : `||||||| b\n${base}`}=======\n${inc}>>>>>>> x\n`;

  it("identical sides suggest current", () => {
    expect(cls(mk("a\n", "a\n"))).toEqual({ classification: "identical", suggestion: "current" });
  });

  it("current equal to base suggests incoming and vice versa", () => {
    expect(cls(mk("o\n", "n\n", "o\n"))).toEqual({
      classification: "one_side_equals_base",
      suggestion: "incoming",
    });
    expect(cls(mk("n\n", "o\n", "o\n"))).toEqual({
      classification: "one_side_equals_base",
      suggestion: "current",
    });
  });

  it("never emits one_side_equals_base without a base", () => {
    expect(cls(mk("a\n", "b\n"), "other")).toEqual({
      classification: "needs_judgment",
      suggestion: null,
    });
  });

  it("whitespace-only differences in TS and JSON have no suggestion", () => {
    expect(cls(mk("const a = 1;\n", "  const   a=1 ;\n"))).toEqual({
      classification: "whitespace_only",
      suggestion: null,
    });
    expect(cls(mk('{"a":1}\n', '{ "a" : 1 }\n'), "json").classification).toBe("whitespace_only");
    expect(cls(mk("const a = 1;\n", "const a = 2;\n")).classification).toBe("needs_judgment");
  });

  it("never treats template or other whitespace differences as whitespace_only", () => {
    const t = mk("<p> a </p>\n", "<p>a</p>\n");
    expect(cls(t, "template").classification).toBe("needs_judgment");
    expect(cls(t, "other").classification).toBe("needs_judgment");
  });
});

describe("parseConflicts on real git output", () => {
  const golden = (name: string) =>
    readFileSync(new URL(`./fixtures/conflicts/${name}/file.txt`, import.meta.url), "utf8");

  it.each(["merge", "rebase", "cherry-pick", "revert", "crlf", "marker-size-9", "zdiff3"])(
    "finds exactly one hunk in the %s golden",
    (name) => {
      const text = golden(name);
      const hunks = hunksOf(text);
      expect(hunks).toHaveLength(1);
      expect(text.slice(hunks[0]!.start, hunks[0]!.end).endsWith(hunks[0]!.eol)).toBe(true);
    },
  );

  it("reports style, size and EOL per scenario, with zdiff3 as diff3", () => {
    const meta = (name: string) => {
      const h = hunksOf(golden(name))[0]!;
      return [h.style, h.markerSize, h.eol];
    };
    expect(meta("merge")).toEqual(["merge", 7, "\n"]);
    expect(meta("revert")).toEqual(["diff3", 7, "\n"]);
    expect(meta("crlf")).toEqual(["diff3", 7, "\r\n"]);
    expect(meta("marker-size-9")).toEqual(["diff3", 9, "\n"]);
    expect(meta("zdiff3")).toEqual(["diff3", 7, "\n"]);
  });

  it("keeps hoisted zdiff3 lines outside the hunk bounds", () => {
    const text = golden("zdiff3");
    const [h] = hunksOf(text);
    expect(text.slice(0, h!.start)).toBe("top\ncontext\n");
    expect(text.slice(h!.end)).toBe("tail\nend\n");
  });
});
