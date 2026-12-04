import { describe, expect, it } from "vitest";
import {
  assertStrictJson,
  checksForFileClass,
} from "../src/services/conflict-resolution-operation.js";
import { PublicOperationalError } from "../src/services/public-errors.js";

function blockedReason(run: () => unknown): string | undefined {
  try {
    run();
  } catch (error) {
    if (PublicOperationalError.is(error) && error.code === "MUTATION_BLOCKED") return error.message;
    throw error;
  }
  return undefined;
}

describe("assertStrictJson", () => {
  it("accepts valid JSON, including repeated keys in different objects", () => {
    expect(
      blockedReason(() =>
        assertStrictJson('{"a":{"x":1},"b":{"x":2},"c":[{"k":1},{"k":2}]}', "package.json"),
      ),
    ).toBeUndefined();
    expect(blockedReason(() => assertStrictJson("[]", "list.json"))).toBeUndefined();
  });

  it("throws MUTATION_BLOCKED naming a parse failure for invalid JSON", () => {
    expect(blockedReason(() => assertStrictJson('{"a": 1,}', "package.json"))).toMatch(
      /^The operation is blocked: package\.json is not valid JSON/,
    );
    expect(blockedReason(() => assertStrictJson("", "empty.json"))).toMatch(/not valid JSON/);
  });

  it("throws MUTATION_BLOCKED for a duplicate key in any object", () => {
    expect(blockedReason(() => assertStrictJson('{"a":1,"a":2}', "package.json"))).toMatch(
      /^The operation is blocked: package\.json has a duplicate key "a"/,
    );
    expect(blockedReason(() => assertStrictJson('{"o":[{"k":1,"z":0,"k":2}]}', "p.json"))).toMatch(
      /duplicate key "k"/,
    );
  });
});

describe("checksForFileClass", () => {
  it("maps each resolvable class to its gate strength and adds byte confinement", () => {
    expect(checksForFileClass("typescript")).toEqual([
      { gate: "typescript_diagnostics", strength: "compiler" },
      { gate: "byte_confinement", strength: "structural" },
    ]);
    expect(checksForFileClass("template")).toEqual([
      { gate: "angular_template_check", strength: "advisory" },
      { gate: "byte_confinement", strength: "structural" },
    ]);
    expect(checksForFileClass("json")).toEqual([
      { gate: "json_parse", strength: "syntax_only" },
      { gate: "byte_confinement", strength: "structural" },
    ]);
  });
});
