import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const skillRoot = path.join(repositoryRoot, "skills", "structural-code-editing");
const read = (...segments: string[]) => readFile(path.join(repositoryRoot, ...segments), "utf8");

const [readme, skill, operations, changelog, adr] = await Promise.all([
  read("README.md"),
  read("skills", "structural-code-editing", "SKILL.md"),
  readFile(path.join(skillRoot, "references", "operations.md"), "utf8"),
  read("CHANGELOG.md"),
  read("docs", "adr", "0018-filesystem-only-conflict-resolution.md"),
]);

function section(text: string, heading: string): string {
  const start = text.indexOf(heading);
  if (start === -1) throw new Error(`missing section ${heading}`);
  const rest = text.slice(start + heading.length);
  const end = rest.search(/\n#{1,4} /u);
  return end === -1 ? rest : rest.slice(0, end);
}

const readmeConflicts = `${section(readme, "#### Git conflict inventory")}\n${section(readme, "#### Git conflict resolution")}`;
const skillConflicts = section(skill, "## Git conflict resolution");
// The conflict tools shipped in the 0.22.0 section (moved out of Unreleased when the candidate was
// cut), so read that section rather than the now-empty Unreleased block.
const releaseStart = changelog.indexOf("## [0.22.0]");
if (releaseStart === -1) throw new Error("CHANGELOG has no ## [0.22.0] section");
const releaseEnd = changelog.indexOf("\n## [", releaseStart + 1);
const released = changelog.slice(releaseStart, releaseEnd === -1 ? undefined : releaseEnd);
const releasedConflicts = released
  .split("\n")
  .filter((line) => /conflict/iu.test(line))
  .join("\n");

const SAVINGS_CLAIM =
  /\b\d+(?:\.\d+)?\s?%|fewer tokens|token savings|saves? (?:\w+ ){0,3}tokens|cheaper|reduces? (?:\w+ ){0,2}tokens/iu;

describe("conflict tools documentation", () => {
  it.each([
    ["README", readmeConflicts],
    ["skill", skillConflicts],
  ])("%s describes markers-only coverage and complete coverage", (_name, text) => {
    expect(text).toContain("markers_only");
    expect(text).toMatch(/every (?:conflict )?hunk/iu);
    expect(text).toMatch(/no partial plan/iu);
  });

  it.each([
    ["README", readmeConflicts],
    ["skill", skillConflicts],
  ])("%s states every gate and its strength", (_name, text) => {
    for (const term of [
      "typescript_diagnostics",
      "angular_template_check",
      "json_parse",
      "byte_confinement",
      "compiler",
      "advisory",
      "syntax_only",
      "structural",
    ]) {
      expect(text, term).toContain(term);
    }
  });

  it("README and skill leave tsconfig and lockfiles to manual resolution", () => {
    for (const text of [readmeConflicts, skillConflicts]) {
      expect(text).toMatch(/tsconfig[^.]*manual/iu);
      expect(text).toMatch(/lockfile/iu);
    }
  });

  it("skill documents the get-then-resolve workflow and the apply step", () => {
    expect(skillConflicts).toContain("ast_get_conflicts");
    expect(skillConflicts).toContain("ast_resolve_conflicts");
    expect(skillConflicts).toContain("ast_apply_operation");
    expect(skillConflicts).toMatch(/git add|stage/iu);
    expect(operations).toContain("ast_resolve_conflicts");
  });

  it("the ADR records the filesystem-only decision and its invariants", () => {
    for (const term of [
      "## Status",
      "markers_only",
      "subprocess",
      "invariant 8",
      "pinned",
      "tsconfig",
    ]) {
      expect(adr, term).toContain(term);
    }
  });

  it("the changelog lists both tools, the new kind, the re-baselines and the limitation", () => {
    expect(released).toContain("ast_resolve_conflicts");
    expect(released).toContain("resolve_conflicts");
    expect(released).toMatch(/re-baselined/iu);
    expect(released).toContain("markers_only");
  });

  it("tool descriptions make no savings claim", async () => {
    for (const tool of ["get_conflicts", "resolve_conflicts"]) {
      const source = await read("src", "tools", `${tool}.ts`);
      expect(source, tool).toContain("description");
      expect(SAVINGS_CLAIM.test(source), tool).toBe(false);
    }
  });

  it("makes no savings claim without citing the measured A/B table", () => {
    for (const text of [readmeConflicts, skillConflicts, operations, adr, releasedConflicts]) {
      if (SAVINGS_CLAIM.test(text)) expect(text).toContain("docs/spikes/conflict-token-ab.md");
    }
    // The detector itself must be able to fire.
    expect(SAVINGS_CLAIM.test("resolving conflicts saves 40% of tokens")).toBe(true);
    expect(SAVINGS_CLAIM.test("a plan is hash-bound and reviewed")).toBe(false);
  });
});
