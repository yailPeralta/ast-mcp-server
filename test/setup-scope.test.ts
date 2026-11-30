import { execFile } from "node:child_process";
import { access, chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { detectInstalledAgents, runAgentSetup } from "../src/services/agent-setup.js";

const execute = promisify(execFile);
const temporaryDirectories: string[] = [];
const bundledSkillPath = path.resolve(
  process.cwd(),
  "skills",
  "structural-code-editing",
  "SKILL.md",
);
const bundledAssets = {
  sourceSkillPath: bundledSkillPath,
  sourceGuidancePath: path.join(path.dirname(bundledSkillPath), "guidance.md"),
  releaseManifestPath: path.join(path.dirname(bundledSkillPath), "releases.json"),
};
const missing = { code: "ENOENT" };

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function createClaudeProject() {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "ast-setup-scope-test-")));
  temporaryDirectories.push(root);
  const bin = path.join(root, "bin");
  const projectRoot = path.join(root, "repo");
  const claudeHome = path.join(root, "claude-home");
  await mkdir(bin);
  await mkdir(projectRoot);
  const claude = path.join(bin, "claude");
  await writeFile(claude, await readFile(path.resolve("scripts/fixtures/fake-agent.mjs")));
  await chmod(claude, 0o755);
  const serverEntryPath = path.join(root, "package", "dist", "index.js");
  await mkdir(path.dirname(serverEntryPath), { recursive: true });
  await writeFile(serverEntryPath, "", "utf8");
  const statePath = path.join(root, "claude-state.json");
  const cwdLog = path.join(root, "cwd.log");
  const environment = {
    ...process.env,
    HOME: root,
    PATH: `${bin}${path.delimiter}${path.dirname(process.execPath)}`,
    CLAUDE_CONFIG_DIR: claudeHome,
    FAKE_CLAUDE_STATE: statePath,
    FAKE_AGENT_CWD_LOG: cwdLog,
  };
  const detections = await detectInstalledAgents({ environment, agents: ["claude"] });
  const getFrom = async (cwd: string) =>
    (await execute(claude, ["mcp", "get", "ast"], { cwd, env: environment })).stdout;
  return {
    root,
    projectRoot,
    claudeHome,
    statePath,
    cwdLog,
    getFrom,
    options: {
      agents: ["claude"] as const,
      detections,
      environment,
      ...bundledAssets,
      serverEntryPath,
      nodeExecutable: process.execPath,
    },
  };
}

describe("setup at a project scope", () => {
  it.each(["project", "local"] as const)(
    "registers Claude at the %s scope from the project root and installs the skill there",
    async (scope) => {
      const project = await createClaudeProject();

      const result = await runAgentSetup({
        ...project.options,
        agents: ["claude"],
        scope,
        projectRoot: project.projectRoot,
        skipGuidance: true,
        // Guidance is never read at a project scope.
        sourceGuidancePath: path.join(project.root, "absent", "guidance.md"),
      });

      expect(result.scope).toBe(scope);
      expect(result.agents).toEqual([
        expect.objectContaining({ agent: "claude", mcp: "configured", skill: "installed" }),
      ]);
      expect(result.agents[0]).not.toHaveProperty("guidance");
      const projectSkill = path.join(
        project.projectRoot,
        ".claude",
        "skills",
        "structural-code-editing",
        "SKILL.md",
      );
      await access(projectSkill);
      expect(new Set(result.physical_writes.map((write) => write.asset))).toEqual(
        new Set(["skill"]),
      );
      expect(
        result.physical_writes.every((write) => write.path.startsWith(project.projectRoot)),
      ).toBe(true);

      // No user-scope registration, skill or guidance.
      await expect(access(project.statePath)).rejects.toMatchObject(missing);
      await expect(access(path.join(project.claudeHome, "skills"))).rejects.toMatchObject(missing);
      await expect(access(path.join(project.claudeHome, "CLAUDE.md"))).rejects.toMatchObject(
        missing,
      );
      await expect(access(path.join(project.projectRoot, "CLAUDE.md"))).rejects.toMatchObject(
        missing,
      );

      // Every Claude MCP command ran from the project root.
      const commands = (await readFile(project.cwdLog, "utf8")).split("\n").filter(Boolean);
      expect(commands.length).toBeGreaterThan(0);
      for (const line of commands) expect(line.split("\t")[1]).toBe(project.projectRoot);
      expect(commands.map((line) => line.split("\t")[0])).toContain(
        `mcp add --scope ${scope} --env AST_MCP_APPLY_GUARD=allow --transport stdio ast -- ${process.execPath} ${project.options.serverEntryPath}`,
      );

      // The entry is visible from the project root only.
      expect(await project.getFrom(project.projectRoot)).toMatch(
        new RegExp(`Scope: ${scope === "local" ? "Local" : "Project"} config`),
      );
      await expect(project.getFrom(project.root)).rejects.toThrow(/No MCP server/);

      const second = await runAgentSetup({
        ...project.options,
        agents: ["claude"],
        scope,
        projectRoot: project.projectRoot,
        skipGuidance: true,
      });
      expect(second.agents[0]).toMatchObject({ mcp: "unchanged", skill: "unchanged" });
    },
  );

  it("registers at the project scope behind an existing user entry", async () => {
    const project = await createClaudeProject();
    await runAgentSetup({ ...project.options, agents: ["claude"], skipGuidance: true });

    const result = await runAgentSetup({
      ...project.options,
      agents: ["claude"],
      scope: "project",
      projectRoot: project.projectRoot,
      skipGuidance: true,
      skipSkill: true,
    });

    expect(result.agents[0]).toMatchObject({ mcp: "configured" });
    expect(await project.getFrom(project.projectRoot)).toMatch(/Scope: Project config/);
    expect(await project.getFrom(project.root)).toMatch(/Scope: User config/);
  });

  it("leaves a requested project scope unchanged when a local entry already serves this package", async () => {
    const project = await createClaudeProject();
    const local = { scope: "local" as const, projectRoot: project.projectRoot };
    await runAgentSetup({ ...project.options, ...local, skipGuidance: true, skipSkill: true });

    const result = await runAgentSetup({
      ...project.options,
      scope: "project",
      projectRoot: project.projectRoot,
      skipGuidance: true,
      skipSkill: true,
    });

    expect(result.agents[0]).toMatchObject({ mcp: "unchanged" });
    expect(await project.getFrom(project.projectRoot)).toMatch(/Scope: Local config/);
  });

  it("rejects agents other than Claude and guidance at a project scope", async () => {
    const project = await createClaudeProject();
    const scoped = { scope: "project" as const, projectRoot: project.projectRoot };

    await expect(runAgentSetup({ ...project.options, ...scoped })).rejects.toMatchObject({
      code: "SETUP_SCOPE_UNSUPPORTED",
    });
    await expect(
      runAgentSetup({ ...project.options, ...scoped, agents: ["claude", "hermes"] }),
    ).rejects.toMatchObject({ code: "SETUP_SCOPE_UNSUPPORTED" });
    await expect(access(project.cwdLog)).rejects.toMatchObject(missing);
  });

  it("omits the scope from a user-scope result", async () => {
    const project = await createClaudeProject();

    const result = await runAgentSetup({ ...project.options, agents: ["claude"] });

    expect(result).not.toHaveProperty("scope");
    expect(JSON.parse(await readFile(project.statePath, "utf8"))).toMatchObject({
      entry: project.options.serverEntryPath,
    });
  });
});
