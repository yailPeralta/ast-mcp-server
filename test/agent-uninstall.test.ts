import { createHash } from "node:crypto";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { detectInstalledAgents, runAgentSetup } from "../src/services/agent-setup.js";
import {
  planAgentUninstall,
  runAgentUninstall,
  type AgentUninstallPlan,
} from "../src/services/agent-uninstall.js";
import { locateInstalledAgents } from "../src/services/agent-setup.js";
import { resolveAgentSelection, type AgentId } from "../src/services/setup-wizard.js";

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
const fakeClients = ["claude", "hermes", "opencode", "codex", "gemini"] as const;
const userAgents: AgentId[] = [...fakeClients];

const temporaryDirectories: string[] = [];
const originalTemporaryDirectory = process.env.TMPDIR;

function restoreTemporaryDirectory(): void {
  if (originalTemporaryDirectory === undefined) delete process.env.TMPDIR;
  else process.env.TMPDIR = originalTemporaryDirectory;
}

beforeEach(restoreTemporaryDirectory);

afterEach(async () => {
  restoreTemporaryDirectory();
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function createEnvironment() {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "ast-uninstall-test-")));
  temporaryDirectories.push(root);
  const bin = path.join(root, "bin");
  const home = path.join(root, "home");
  const projectRoot = path.join(root, "repo");
  const temporaryParent = path.join(root, "tmp");
  for (const directory of [bin, home, projectRoot, temporaryParent]) await mkdir(directory);
  const fixture = await readFile(path.resolve("scripts/fixtures/fake-agent.mjs"));
  for (const client of fakeClients) {
    await writeFile(path.join(bin, client), fixture);
    await chmod(path.join(bin, client), 0o755);
  }
  const serverEntryPath = path.join(root, "package", "dist", "index.js");
  await mkdir(path.dirname(serverEntryPath), { recursive: true });
  await writeFile(serverEntryPath, "", "utf8");
  const invocationLog = path.join(root, "invocations.log");
  const environment: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: home,
    PATH: `${bin}${path.delimiter}${path.dirname(process.execPath)}`,
    CLAUDE_CONFIG_DIR: path.join(home, ".claude"),
    CODEX_HOME: path.join(home, ".codex"),
    FAKE_AGENT_INVOCATION_LOG: invocationLog,
    ...Object.fromEntries(
      fakeClients.map((client) => [
        `FAKE_${client.toUpperCase()}_STATE`,
        path.join(root, `${client}-state.json`),
      ]),
    ),
  };
  delete environment.OPENCODE_CONFIG;
  delete environment.OPENCODE_CONFIG_DIR;
  delete environment.HERMES_HOME;
  return {
    root,
    home,
    projectRoot,
    invocationLog,
    environment,
    serverEntryPath,
    useTemporaryParent: () => {
      process.env.TMPDIR = temporaryParent;
    },
    base: {
      environment,
      ...bundledAssets,
      serverEntryPath,
      nodeExecutable: process.execPath,
    },
  };
}

type Environment = Awaited<ReturnType<typeof createEnvironment>>;
type Extra = Partial<Parameters<typeof runAgentUninstall>[0]>;

/** Every regular file under the directory with its mode and content hash. */
async function files(directory: string): Promise<string[]> {
  const entries: string[] = [];
  const visit = async (current: string): Promise<void> => {
    for (const name of (await readdir(current)).sort()) {
      const entry = path.join(current, name);
      const info = await stat(entry);
      if (info.isDirectory()) await visit(entry);
      else {
        const hash = createHash("sha256")
          .update(await readFile(entry))
          .digest("hex");
        entries.push(`${path.relative(directory, entry)} ${info.mode} ${hash}`);
      }
    }
  };
  await visit(directory);
  return entries;
}

/** Every entry under the directory, directories included, with mtime. */
async function fullSnapshot(directory: string): Promise<string[]> {
  const entries: string[] = [];
  const visit = async (current: string): Promise<void> => {
    for (const name of (await readdir(current)).sort()) {
      const entry = path.join(current, name);
      const info = await stat(entry);
      const relative = path.relative(directory, entry);
      if (info.isDirectory()) {
        entries.push(`${relative}/ ${info.mode} ${info.mtimeMs}`);
        await visit(entry);
      } else {
        const hash = createHash("sha256")
          .update(await readFile(entry))
          .digest("hex");
        entries.push(`${relative} ${info.mode} ${info.size} ${info.mtimeMs} ${hash}`);
      }
    }
  };
  await visit(directory);
  return entries;
}

async function readInvocations(
  log: string,
): Promise<Array<{ client: string; args: string[]; cwd: string }>> {
  const content = await readFile(log, "utf8").catch(() => "");
  return content
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [client, args, cwd] = line.split("\t");
      return { client: client!, args: JSON.parse(args!) as string[], cwd: cwd! };
    });
}

async function setup(fake: Environment, agents: AgentId[], extra: Extra = {}) {
  fake.useTemporaryParent();
  const detections = await detectInstalledAgents({ environment: fake.environment, agents });
  return runAgentSetup({
    ...fake.base,
    agents: resolveAgentSelection(agents, detections),
    detections,
    ...extra,
  });
}

async function uninstall(fake: Environment, agents: AgentId[], extra: Extra = {}) {
  fake.useTemporaryParent();
  const detections = await detectInstalledAgents({ environment: fake.environment, agents });
  return runAgentUninstall({
    ...fake.base,
    agents: resolveAgentSelection(agents, detections),
    detections,
    ...extra,
  });
}

async function dryRun(
  fake: Environment,
  agents: AgentId[],
  extra: Extra = {},
): Promise<AgentUninstallPlan> {
  fake.useTemporaryParent();
  const detections = await locateInstalledAgents({ environment: fake.environment, agents });
  return planAgentUninstall({
    ...fake.base,
    agents: resolveAgentSelection(agents, detections),
    detections,
    ...extra,
  });
}

function projectScope(fake: Environment, scope: "local" | "project"): Extra {
  return { scope, projectRoot: fake.projectRoot, skipGuidance: true };
}

async function claudeScopedState(fake: Environment) {
  return JSON.parse(await readFile(`${fake.environment.FAKE_CLAUDE_STATE}.scopes.json`, "utf8"));
}

const skillPath = (fake: Environment) =>
  path.join(fake.home, ".claude", "skills", "structural-code-editing", "SKILL.md");
const claudeGuidancePath = (fake: Environment) => path.join(fake.home, ".claude", "CLAUDE.md");

describe("uninstall after setup", () => {
  it("leaves no file or registration that setup created at user scope", async () => {
    const fake = await createEnvironment();
    // User files that setup does not own, one of which receives the managed block.
    await mkdir(path.join(fake.home, ".claude"));
    await writeFile(claudeGuidancePath(fake), "# My instructions\n\nKeep this.\n");
    await writeFile(path.join(fake.home, ".claude", "settings.json"), "{}\n");
    const before = await files(fake.home);

    await setup(fake, userAgents);
    expect(await files(fake.home)).not.toEqual(before);
    const result = await uninstall(fake, userAgents);

    expect(await files(fake.home)).toEqual(before);
    for (const client of fakeClients) {
      await expect(stat(fake.environment[`FAKE_${client.toUpperCase()}_STATE`]!)).rejects.toThrow();
    }
    await expect(
      stat(path.join(fake.home, ".claude", "skills", "structural-code-editing")),
    ).rejects.toThrow();
    expect(result).toMatchObject({ version: 2, status: "ok", command: "uninstall" });
    expect(result.preserved).toEqual([]);
    expect(result.agents).toEqual(
      userAgents.map((agent) =>
        expect.objectContaining({
          agent,
          mcp: "removed",
          skill: "removed",
          guidance: agent === "hermes" ? "skill_only" : "removed",
        }),
      ),
    );
    expect(result.physical_writes).toContainEqual({
      path: claudeGuidancePath(fake),
      asset: "guidance",
      status: "updated",
    });
    expect(result.physical_writes).toContainEqual({
      path: path.join(fake.home, ".config", "opencode", "opencode.json"),
      asset: "mcp_config",
      status: "removed",
    });
  });

  it("reports everything absent on a second uninstall", async () => {
    const fake = await createEnvironment();
    await setup(fake, ["claude", "opencode"]);
    await uninstall(fake, ["claude", "opencode"]);

    const again = await uninstall(fake, ["claude", "opencode"]);

    expect(again.physical_writes).toEqual([]);
    expect(again.agents).toEqual([
      expect.objectContaining({ mcp: "absent", skill: "absent", guidance: "absent" }),
      expect.objectContaining({ mcp: "absent", skill: "absent", guidance: "absent" }),
    ]);
  });

  it.each(["local", "project"] as const)(
    "leaves no file or registration that setup created at the %s scope",
    async (scope) => {
      const fake = await createEnvironment();
      const before = await files(fake.projectRoot);

      await setup(fake, ["claude"], projectScope(fake, scope));
      const result = await uninstall(fake, ["claude"], projectScope(fake, scope));

      expect(await files(fake.projectRoot)).toEqual(before);
      expect((await claudeScopedState(fake))[scope]).toEqual({});
      expect(result.scope).toBe(scope);
      expect(result.agents).toEqual([
        expect.objectContaining({ agent: "claude", mcp: "removed", skill: "removed" }),
      ]);
      expect(result.agents[0]).not.toHaveProperty("guidance");
    },
  );

  it("removes the project entry and keeps the lower-precedence user entry", async () => {
    const fake = await createEnvironment();
    await setup(fake, ["claude"], { skipSkill: true, skipGuidance: true });
    await setup(fake, ["claude"], { ...projectScope(fake, "project"), skipSkill: true });

    const result = await uninstall(fake, ["claude"], {
      ...projectScope(fake, "project"),
      skipSkill: true,
    });

    expect(result.agents[0]).toMatchObject({ mcp: "removed" });
    expect((await claudeScopedState(fake)).project).toEqual({});
    expect(JSON.parse(await readFile(fake.environment.FAKE_CLAUDE_STATE!, "utf8"))).toMatchObject({
      entry: fake.serverEntryPath,
    });
  });

  it("preserves an entry that is ours only through a higher-precedence scope", async () => {
    const fake = await createEnvironment();
    await setup(fake, ["claude"], { ...projectScope(fake, "local"), skipSkill: true });
    const before = await readFile(`${fake.environment.FAKE_CLAUDE_STATE}.scopes.json`, "utf8");

    const result = await uninstall(fake, ["claude"], {
      ...projectScope(fake, "project"),
      skipSkill: true,
    });

    expect(result.agents[0]).toMatchObject({ mcp: "preserved" });
    expect(result.preserved).toEqual([
      { asset: "mcp", agent: "claude", reason: expect.stringMatching(/local/) },
    ]);
    expect(await readFile(`${fake.environment.FAKE_CLAUDE_STATE}.scopes.json`, "utf8")).toBe(
      before,
    );
  });
});

describe("uninstall preserves what the user changed", () => {
  it("preserves and reports a user-edited skill", async () => {
    const fake = await createEnvironment();
    await setup(fake, ["claude"]);
    const edited = `${await readFile(skillPath(fake), "utf8")}\nMy note.\n`;
    await writeFile(skillPath(fake), edited);

    const result = await uninstall(fake, ["claude"]);

    expect(await readFile(skillPath(fake), "utf8")).toBe(edited);
    expect(
      await stat(path.join(path.dirname(skillPath(fake)), "references", "operations.md")),
    ).toBeTruthy();
    expect(result.agents[0]).toMatchObject({ mcp: "removed", skill: "preserved" });
    expect(result.preserved).toEqual([
      {
        asset: "skill",
        path: path.dirname(skillPath(fake)),
        reason: expect.stringMatching(/shipped/),
      },
    ]);
  });

  it("removes a skill that matches a predecessor release", async () => {
    const fake = await createEnvironment();
    const manifest = JSON.parse(await readFile(bundledAssets.releaseManifestPath, "utf8"));
    expect(manifest.predecessors.length).toBeGreaterThan(0);
    // The predecessor bytes are not shipped here; a manifest that admits the local bytes stands
    // in for one.
    const legacy = Buffer.from("legacy skill\n");
    const legacyHash = createHash("sha256").update(legacy).digest("hex");
    const manifestPath = path.join(fake.root, "releases.json");
    manifest.predecessors.push({ version: "0.0.1", sha256: legacyHash, npm_versions: ["9.9.9"] });
    await writeFile(manifestPath, JSON.stringify(manifest));
    await mkdir(path.dirname(skillPath(fake)), { recursive: true });
    await writeFile(skillPath(fake), legacy);

    const result = await uninstall(fake, ["claude"], {
      releaseManifestPath: manifestPath,
      skipGuidance: true,
    });

    expect(result.agents[0]).toMatchObject({ skill: "removed" });
    await expect(stat(path.dirname(skillPath(fake)))).rejects.toThrow();
  });

  it("preserves and reports a user-edited guidance block", async () => {
    const fake = await createEnvironment();
    await setup(fake, ["claude"]);
    const original = await readFile(claudeGuidancePath(fake), "utf8");
    const edited = original.replace(/(begin -->\n)/, "$1My own line.\n");
    expect(edited).not.toBe(original);
    await writeFile(claudeGuidancePath(fake), edited);

    const result = await uninstall(fake, ["claude"]);

    expect(await readFile(claudeGuidancePath(fake), "utf8")).toBe(edited);
    expect(result.agents[0]).toMatchObject({ guidance: "preserved", skill: "removed" });
    expect(result.preserved).toEqual([
      {
        asset: "guidance",
        path: claudeGuidancePath(fake),
        reason: expect.stringMatching(/edited/),
      },
    ]);
  });

  it("keeps user content around the managed block byte for byte", async () => {
    const fake = await createEnvironment();
    await mkdir(path.join(fake.home, ".claude"));
    await writeFile(claudeGuidancePath(fake), "# Before\r\n");
    await setup(fake, ["claude"], { skipSkill: true });
    const installed = await readFile(claudeGuidancePath(fake), "utf8");
    await writeFile(claudeGuidancePath(fake), `${installed}## After\r\n`);

    await uninstall(fake, ["claude"], { skipSkill: true });

    expect(await readFile(claudeGuidancePath(fake), "utf8")).toBe("# Before\r\n## After\r\n");
  });

  it("preserves and reports a foreign MCP entry", async () => {
    const fake = await createEnvironment();
    const foreign = JSON.stringify({ command: "/other/node", entry: "/other/index.js" });
    await writeFile(fake.environment.FAKE_CLAUDE_STATE!, foreign);

    const result = await uninstall(fake, ["claude"], { skipSkill: true, skipGuidance: true });

    expect(await readFile(fake.environment.FAKE_CLAUDE_STATE!, "utf8")).toBe(foreign);
    expect(result.agents[0]).toMatchObject({ mcp: "preserved" });
    expect(result.preserved).toEqual([
      { asset: "mcp", agent: "claude", reason: expect.stringMatching(/does not match/) },
    ]);
    const executed = (await readInvocations(fake.invocationLog)).map((entry) => entry.args);
    expect(executed.some((args) => args[1] === "remove")).toBe(false);
  });

  it("preserves a foreign OpenCode entry and keeps the configuration bytes", async () => {
    const fake = await createEnvironment();
    const configPath = path.join(fake.home, ".config", "opencode", "opencode.json");
    await mkdir(path.dirname(configPath), { recursive: true });
    const content = '{\n  // mine\n  "mcp": { "ast": { "type": "remote", "url": "x" } }\n}\n';
    await writeFile(configPath, content);

    const result = await uninstall(fake, ["opencode"], { skipSkill: true, skipGuidance: true });

    expect(await readFile(configPath, "utf8")).toBe(content);
    expect(result.agents[0]).toMatchObject({ mcp: "preserved" });
    expect(result.preserved).toEqual([
      {
        asset: "mcp",
        agent: "opencode",
        path: configPath,
        reason: expect.stringMatching(/does not match/),
      },
    ]);
  });

  it("removes only mcp.ast from an OpenCode configuration with other content", async () => {
    const fake = await createEnvironment();
    const configPath = path.join(fake.home, ".config", "opencode", "opencode.json");
    await mkdir(path.dirname(configPath), { recursive: true });
    const content = '{\n  // mine\n  "theme": "dark"\n}\n';
    await writeFile(configPath, content);
    await setup(fake, ["opencode"], { skipSkill: true, skipGuidance: true });
    expect(await readFile(configPath, "utf8")).not.toBe(content);

    const result = await uninstall(fake, ["opencode"], { skipSkill: true, skipGuidance: true });

    expect(await readFile(configPath, "utf8")).toBe(content);
    expect(result.physical_writes).toEqual([
      { path: configPath, asset: "mcp_config", status: "updated" },
    ]);
  });
});

describe("uninstall dry run", () => {
  it("runs no agent command and changes no file", async () => {
    const fake = await createEnvironment();
    await setup(fake, userAgents);
    await rm(fake.invocationLog);
    const before = await fullSnapshot(fake.root);

    const plan = await dryRun(fake, userAgents);

    expect(plan).toMatchObject({ status: "ok", command: "uninstall", dry_run: true });
    expect(plan.agents.map((item) => item.agent)).toEqual(userAgents);
    expect(await readInvocations(fake.invocationLog)).toEqual([]);
    expect(await fullSnapshot(fake.root)).toEqual(before);
  });

  it.each<[string, AgentId[], (fake: Environment) => Extra]>([
    ["at user scope", userAgents, () => ({})],
    ["at project scope", ["claude"], (fake) => projectScope(fake, "project")],
  ])("matches the files and commands of the real uninstall %s", async (_label, agents, extra) => {
    const fake = await createEnvironment();
    await setup(fake, agents, extra(fake));
    // A user-edited block shows that the preserved files match as well.
    const guidance = await readFile(claudeGuidancePath(fake), "utf8").catch(() => undefined);
    if (guidance !== undefined)
      await writeFile(claudeGuidancePath(fake), guidance.replace("begin -->\n", "begin -->\nx\n"));
    await rm(fake.invocationLog);

    const plan = await dryRun(fake, agents, extra(fake));
    const result = await uninstall(fake, agents, extra(fake));

    const key = (write: { path: string; asset: string; status: string }) =>
      `${write.asset} ${write.status} ${write.path}`;
    expect(result.physical_writes.map(key).sort()).toEqual(
      plan.files
        .filter((file) => file.status !== "preserved")
        .map(key)
        .sort(),
    );
    const invocations = await readInvocations(fake.invocationLog);
    for (const agent of agents) {
      const item = plan.agents.find((candidate) => candidate.agent === agent)!;
      const executed = invocations.filter((entry) => entry.client === agent);
      expect(executed[0]?.args).toEqual(item.version_check.args);
      const branch = item.branches.current;
      expect(branch !== undefined && "commands" in branch).toBe(true);
      const expected = [
        ...item.inspect,
        ...(branch && "commands" in branch ? branch.commands : []),
      ].map((command) => command.args);
      const actual = executed.slice(1).map((entry) => entry.args);
      let index = 0;
      for (const candidate of expected) {
        if (index < actual.length && JSON.stringify(candidate) === JSON.stringify(actual[index]))
          index += 1;
      }
      expect(index).toBe(actual.length);
      if (item.cwd !== "<temporary directory>") {
        for (const entry of executed.slice(1)) expect(entry.cwd).toBe(item.cwd);
      }
    }
  });

  it("plans the unregister branch from the command builders", async () => {
    const fake = await createEnvironment();

    const plan = await dryRun(fake, ["claude"], projectScope(fake, "project"));

    const claude = plan.agents[0]!;
    expect(claude.cwd).toBe(fake.projectRoot);
    expect(claude.inspect).toEqual([{ args: ["mcp", "get", "ast"] }]);
    expect(claude.branches).toEqual({
      missing: { commands: [] },
      current: {
        commands: [
          { args: ["mcp", "remove", "ast", "--scope", "project"] },
          { args: ["mcp", "get", "ast"] },
        ],
      },
      repairable: {
        commands: [
          { args: ["mcp", "remove", "ast", "--scope", "project"] },
          { args: ["mcp", "get", "ast"] },
        ],
      },
      shadowed: { preserve: true },
      conflict: { preserve: true },
    });
    expect(plan.files).toEqual([]);
  });
});
