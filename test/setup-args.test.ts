import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  assertSetupProjectRoot,
  parseSetupArgs,
  SetupUsageError,
} from "../src/services/setup-args.js";

const cwd = path.resolve("/work/repo");
const claudeProject = ["--agents", "claude", "--yes", "--no-guidance"];

function usageFailure(args: string[]): SetupUsageError {
  try {
    parseSetupArgs(args, cwd);
  } catch (error) {
    expect(error).toBeInstanceOf(SetupUsageError);
    return error as SetupUsageError;
  }
  throw new Error(`Expected a usage error for: ${args.join(" ")}`);
}

const temporaryDirectories: string[] = [];
afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((item) => rm(item, { recursive: true, force: true })),
  );
});

describe("setup argument parsing", () => {
  it("defaults to the user scope without a project root", () => {
    expect(parseSetupArgs(["--agents", "claude,hermes", "--yes"], cwd)).toEqual({
      agents: ["claude", "hermes"],
      yes: true,
      forceSkill: false,
      noSkill: false,
      noGuidance: false,
      dryRun: false,
      scope: "user",
    });
  });

  it("accepts an explicit user scope with any agents and guidance", () => {
    expect(parseSetupArgs(["--agents", "all", "--yes", "--scope", "user"], cwd)).toMatchObject({
      agents: { mode: "all" },
      scope: "user",
    });
    expect(parseSetupArgs(["--agents", "all", "--yes", "--scope", "user"], cwd)).not.toHaveProperty(
      "projectRoot",
    );
  });

  it.each(["local", "project"] as const)(
    "accepts the %s scope for Claude and defaults the project root to the cwd",
    (scope) => {
      expect(parseSetupArgs([...claudeProject, "--scope", scope], cwd)).toMatchObject({
        agents: ["claude"],
        scope,
        projectRoot: cwd,
        noGuidance: true,
      });
    },
  );

  it("resolves a relative project root against the cwd", () => {
    expect(
      parseSetupArgs([...claudeProject, "--scope", "project", "--project-root", "../other"], cwd),
    ).toMatchObject({ projectRoot: path.resolve(cwd, "../other") });
  });

  it("keeps the skill options at a project scope", () => {
    expect(parseSetupArgs([...claudeProject, "--scope", "local", "--no-skill"], cwd)).toMatchObject(
      { scope: "local", noSkill: true },
    );
  });

  it.each([
    [["--scope", "global"]],
    [["--scope"]],
    [["--scope", "--yes"]],
    [["--scope", "user", "--scope", "user"]],
    [["--scope", "project", "--project-root", "a", "--project-root", "b"]],
    [["--scope", "project", "--project-root"]],
    [["--scope", "project", "--project-root", "--no-skill"]],
  ])("rejects malformed scope arguments %j", (extra) => {
    usageFailure([...claudeProject, ...extra]);
  });

  it("rejects a project root with the user scope", () => {
    usageFailure(["--agents", "claude", "--yes", "--project-root", "/repo"]);
    usageFailure(["--agents", "claude", "--yes", "--scope", "user", "--project-root", "/repo"]);
  });

  it.each([
    [["--agents", "hermes", "--yes", "--no-guidance"]],
    [["--agents", "claude,hermes", "--yes", "--no-guidance"]],
    [["--agents", "all", "--yes", "--no-guidance"]],
  ])("limits a project scope to Claude: %j", (base) => {
    expect(usageFailure([...base, "--scope", "project"]).message).toMatch(/only.*claude/i);
  });

  it("requires non-interactive setup for a project scope", () => {
    expect(usageFailure(["--scope", "local", "--no-guidance"]).message).toMatch(
      /--agents claude --yes/,
    );
  });

  it("requires --no-guidance for a project scope", () => {
    const failure = usageFailure(["--agents", "claude", "--yes", "--scope", "project"]);
    expect(failure.message).toMatch(/guidance/i);
    expect(failure.message).toContain("--no-guidance");
  });

  it("accepts --dry-run with an explicit agent list and the other setup options", () => {
    expect(parseSetupArgs(["--agents", "claude,hermes", "--yes", "--dry-run"], cwd)).toMatchObject({
      agents: ["claude", "hermes"],
      dryRun: true,
    });
    expect(
      parseSetupArgs(
        [...claudeProject, "--scope", "project", "--no-skill", "--dry-run", "--project-root", "x"],
        cwd,
      ),
    ).toMatchObject({
      dryRun: true,
      scope: "project",
      noSkill: true,
      projectRoot: path.resolve(cwd, "x"),
    });
    expect(
      parseSetupArgs(["--agents", "claude", "--yes", "--force-skill", "--dry-run"], cwd),
    ).toMatchObject({ dryRun: true, forceSkill: true });
  });

  it("rejects a duplicate --dry-run", () => {
    usageFailure(["--agents", "claude", "--yes", "--dry-run", "--dry-run"]);
  });

  it.each([[["--agents", "all", "--yes", "--dry-run"]], [["--dry-run"]]])(
    "rejects --dry-run when setup has to detect the agents: %j",
    (args) => {
      expect(usageFailure(args).message).toMatch(/--dry-run.*--agents/);
    },
  );
});

describe("setup project root validation", () => {
  it("accepts an existing directory", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "ast-setup-args-"));
    temporaryDirectories.push(root);
    await expect(assertSetupProjectRoot(root)).resolves.toBeUndefined();
  });

  it("rejects a missing path or a file", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "ast-setup-args-"));
    temporaryDirectories.push(root);
    const file = path.join(root, "file");
    await writeFile(file, "", "utf8");
    await expect(assertSetupProjectRoot(path.join(root, "absent"))).rejects.toBeInstanceOf(
      SetupUsageError,
    );
    await expect(assertSetupProjectRoot(file)).rejects.toThrow(/not a directory/);
  });
});
