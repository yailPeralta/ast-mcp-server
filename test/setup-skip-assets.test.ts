import { access, chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { detectInstalledAgents, runAgentSetup } from "../src/services/agent-setup.js";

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

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

const fakeClaude = `#!/usr/bin/env node
import fs from "node:fs";

const args = process.argv.slice(2);
const statePath = process.env.FAKE_CLAUDE_STATE;

if (args[0] === "--version") {
  console.log("2.1.201 (Claude Code)");
  process.exit(0);
}

if (args[0] === "mcp" && args[1] === "get") {
  if (!fs.existsSync(statePath)) {
    console.error('No MCP server named "ast".');
    process.exit(1);
  }
  const state = JSON.parse(fs.readFileSync(statePath, "utf8"));
  console.log(\`ast:
  Scope: User config (available in all your projects)
  Status: ✔ Connected
  Type: stdio
  Command: \${state.command}
  Args: \${state.entry}
  Environment:
    AST_MCP_APPLY_GUARD=\${state.guard}\`);
  process.exit(0);
}

if (args[0] === "mcp" && args[1] === "add") {
  const separator = args.indexOf("--");
  const guard = args[args.indexOf("--env") + 1].split("=")[1];
  fs.writeFileSync(statePath, JSON.stringify({ command: args[separator + 1], entry: args[separator + 2], guard }));
  console.log("Added stdio MCP server ast");
  process.exit(0);
}

console.error("Unsupported fake command: " + args.join(" "));
process.exit(2);
`;

const MALFORMED_GUIDANCE =
  "human\n<!-- ast-tool:structural-code-editing guidance v2 begin -->\nunknown\n";

async function createClaudeHome(): Promise<{
  options: Parameters<typeof runAgentSetup>[0];
  statePath: string;
  skillPath: string;
  guidancePath: string;
}> {
  const root = await mkdtemp(path.join(os.tmpdir(), "ast-setup-skip-test-"));
  temporaryDirectories.push(root);
  const bin = path.join(root, "bin");
  await mkdir(bin);
  await writeFile(path.join(bin, "package.json"), '{"type":"module"}\n', "utf8");
  await writeFile(path.join(bin, "claude"), fakeClaude, "utf8");
  await chmod(path.join(bin, "claude"), 0o755);
  const serverEntryPath = path.join(root, "package", "dist", "index.js");
  await mkdir(path.dirname(serverEntryPath), { recursive: true });
  await writeFile(serverEntryPath, "", "utf8");
  const claudeHome = path.join(root, "claude-home");
  const statePath = path.join(root, "claude-state.json");
  const environment = {
    ...process.env,
    HOME: root,
    PATH: `${bin}${path.delimiter}${path.dirname(process.execPath)}`,
    CLAUDE_CONFIG_DIR: claudeHome,
    FAKE_CLAUDE_STATE: statePath,
  };
  const detections = await detectInstalledAgents({ environment, agents: ["claude"] });
  return {
    options: {
      agents: ["claude"],
      detections,
      environment,
      ...bundledAssets,
      serverEntryPath,
      nodeExecutable: process.execPath,
    },
    statePath,
    skillPath: path.join(claudeHome, "skills", "structural-code-editing", "SKILL.md"),
    guidancePath: path.join(claudeHome, "CLAUDE.md"),
  };
}

const missing = { code: "ENOENT" };

describe("setup without the bundled skill or the managed guidance", () => {
  it("installs the skill and the guidance by default", async () => {
    const { options, statePath, skillPath, guidancePath } = await createClaudeHome();

    const result = await runAgentSetup(options);

    expect(result.agents).toEqual([
      expect.objectContaining({
        agent: "claude",
        mcp: "configured",
        skill: "installed",
        guidance: "installed",
      }),
    ]);
    expect(new Set(result.physical_writes.map((write) => write.asset))).toEqual(
      new Set(["skill", "guidance"]),
    );
    await access(statePath);
    await access(skillPath);
    await access(guidancePath);
  });

  it("skips the skill and still writes the guidance and the MCP registration", async () => {
    const { options, statePath, skillPath, guidancePath } = await createClaudeHome();

    const result = await runAgentSetup({ ...options, skipSkill: true });

    expect(result.agents[0]).toMatchObject({ mcp: "configured", guidance: "installed" });
    expect(result.agents[0]).not.toHaveProperty("skill");
    expect(result.physical_writes.map((write) => write.asset)).toEqual(["guidance"]);
    await expect(access(path.dirname(skillPath))).rejects.toMatchObject(missing);
    await access(guidancePath);
    await access(statePath);
  });

  it("skips the guidance and still writes the skill and the MCP registration", async () => {
    const { options, statePath, skillPath, guidancePath } = await createClaudeHome();

    const result = await runAgentSetup({ ...options, skipGuidance: true });

    expect(result.agents[0]).toMatchObject({ mcp: "configured", skill: "installed" });
    expect(result.agents[0]).not.toHaveProperty("guidance");
    expect(new Set(result.physical_writes.map((write) => write.asset))).toEqual(new Set(["skill"]));
    await expect(access(guidancePath)).rejects.toMatchObject(missing);
    await access(skillPath);
    await access(statePath);
  });

  it("only registers the MCP server when both are skipped", async () => {
    const { options, statePath, skillPath, guidancePath } = await createClaudeHome();
    const skipBoth = { ...options, skipSkill: true, skipGuidance: true };

    const first = await runAgentSetup(skipBoth);
    const second = await runAgentSetup(skipBoth);

    expect(first.agents[0]).toMatchObject({ agent: "claude", mcp: "configured" });
    expect(first.agents[0]).not.toHaveProperty("skill");
    expect(first.agents[0]).not.toHaveProperty("guidance");
    expect(first.physical_writes).toEqual([]);
    expect(second.agents[0]).toMatchObject({ agent: "claude", mcp: "unchanged" });
    expect(JSON.parse(await readFile(statePath, "utf8"))).toMatchObject({
      entry: options.serverEntryPath,
    });
    await expect(access(path.dirname(skillPath))).rejects.toMatchObject(missing);
    await expect(access(guidancePath)).rejects.toMatchObject(missing);
  });

  it("leaves a customized skill untouched instead of failing when the skill is skipped", async () => {
    const { options, statePath, skillPath } = await createClaudeHome();
    await mkdir(path.dirname(skillPath), { recursive: true });
    await writeFile(skillPath, "custom skill\n", "utf8");

    await expect(runAgentSetup(options)).rejects.toMatchObject({ code: "AGENT_SKILL_CONFLICT" });
    const result = await runAgentSetup({ ...options, skipSkill: true });

    expect(result.agents[0]).toMatchObject({ mcp: "configured" });
    expect(await readFile(skillPath, "utf8")).toBe("custom skill\n");
    await access(statePath);
  });

  it("does not read the bundled skill source when the skill is skipped", async () => {
    const { options, statePath } = await createClaudeHome();

    await runAgentSetup({
      ...options,
      skipSkill: true,
      sourceSkillPath: path.join(path.dirname(options.serverEntryPath), "absent", "SKILL.md"),
    });

    await access(statePath);
  });

  it("leaves malformed managed guidance untouched instead of failing when the guidance is skipped", async () => {
    const { options, statePath, guidancePath } = await createClaudeHome();
    await mkdir(path.dirname(guidancePath), { recursive: true });
    await writeFile(guidancePath, MALFORMED_GUIDANCE, "utf8");

    await expect(runAgentSetup(options)).rejects.toMatchObject({
      code: "AGENT_GUIDANCE_CONFLICT",
    });
    const result = await runAgentSetup({ ...options, skipGuidance: true });

    expect(result.agents[0]).toMatchObject({ mcp: "configured", skill: "installed" });
    expect(await readFile(guidancePath, "utf8")).toBe(MALFORMED_GUIDANCE);
    await access(statePath);
  });
});
