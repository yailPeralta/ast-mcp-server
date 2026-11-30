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
import {
  detectInstalledAgents,
  locateInstalledAgents,
  planAgentSetup,
  runAgentSetup,
  type AgentSetupPlan,
  type AgentSetupPlanItem,
} from "../src/services/agent-setup.js";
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
const fakeClients = ["claude", "hermes", "opencode", "gemini"] as const;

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
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "ast-setup-dry-run-test-")));
  temporaryDirectories.push(root);
  const bin = path.join(root, "bin");
  const home = path.join(root, "home");
  const projectRoot = path.join(root, "repo");
  // Setup creates its temporary directories here, so a new one is observable.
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
  return {
    root,
    projectRoot,
    temporaryParent,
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

/** Every entry under the directory with its type, mode, size, mtime and content hash. */
async function snapshot(directory: string): Promise<string[]> {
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

async function dryRun(
  fake: Environment,
  agents: AgentId[],
  extra: Partial<Parameters<typeof planAgentSetup>[0]> = {},
): Promise<AgentSetupPlan> {
  fake.useTemporaryParent();
  const detections = await locateInstalledAgents({ environment: fake.environment, agents });
  return planAgentSetup({
    ...fake.base,
    agents: resolveAgentSelection(agents, detections),
    detections,
    ...extra,
  });
}

async function realRun(
  fake: Environment,
  agents: AgentId[],
  extra: Partial<Parameters<typeof runAgentSetup>[0]> = {},
) {
  fake.useTemporaryParent();
  const detections = await detectInstalledAgents({ environment: fake.environment, agents });
  return runAgentSetup({
    ...fake.base,
    agents: resolveAgentSelection(agents, detections),
    detections,
    ...extra,
  });
}

function agentPlan(plan: AgentSetupPlan, agent: AgentId): AgentSetupPlanItem {
  const item = plan.agents.find((candidate) => candidate.agent === agent);
  if (item === undefined) throw new Error(`No plan for ${agent}.`);
  return item;
}

/** True when every needle appears in the haystack in the same order. */
function isSubsequence(needles: string[][], haystack: string[][]): boolean {
  let index = 0;
  for (const candidate of haystack) {
    if (index < needles.length && JSON.stringify(candidate) === JSON.stringify(needles[index]))
      index += 1;
  }
  return index === needles.length;
}

function branchArgs(item: AgentSetupPlanItem, status: "missing" | "repairable"): string[][] {
  const branch = item.branches[status];
  if (branch === undefined || "stop" in branch) throw new Error(`No ${status} branch.`);
  return [...item.inspect, ...branch.commands].map((command) => command.args);
}

const dryRunCases: Array<[string, AgentId[], Partial<Parameters<typeof planAgentSetup>[0]>]> = [
  ["Claude Code at user scope", ["claude"], {}],
  ["Claude Code at project scope", ["claude"], { scope: "project", skipGuidance: true }],
  ["Hermes", ["hermes"], {}],
  ["OpenCode", ["opencode"], {}],
  ["Gemini CLI", ["gemini"], {}],
  ["every fake agent together", [...fakeClients], {}],
];

describe("setup dry run", () => {
  it.each(dryRunCases)(
    "runs no agent command and changes no file for %s",
    async (_label, agents, extra) => {
      const fake = await createEnvironment();
      const before = await snapshot(fake.root);

      const plan = await dryRun(fake, agents, {
        ...extra,
        ...(extra.scope ? { projectRoot: fake.projectRoot } : {}),
      });

      expect(plan).toMatchObject({ status: "ok", command: "setup", dry_run: true });
      expect(plan.agents.map((item) => item.agent)).toEqual(agents);
      expect(await readInvocations(fake.invocationLog)).toEqual([]);
      expect(await snapshot(fake.root)).toEqual(before);
    },
  );

  it("plans the conditional MCP branches from the command builders", async () => {
    const fake = await createEnvironment();

    const plan = await dryRun(fake, ["claude", "hermes", "opencode"]);

    const claude = agentPlan(plan, "claude");
    expect(claude.executable).toBe(path.join(fake.root, "bin", "claude"));
    expect(claude.version_check).toEqual({ args: ["--version"], cwd: process.cwd() });
    expect(claude.cwd).toBe("<temporary directory>");
    expect(claude.inspect).toEqual([{ args: ["mcp", "get", "ast"] }]);
    const register = {
      args: [
        "mcp",
        "add",
        "--scope",
        "user",
        "--env",
        "AST_MCP_APPLY_GUARD=allow",
        "--transport",
        "stdio",
        "ast",
        "--",
        process.execPath,
        fake.serverEntryPath,
      ],
    };
    expect(claude.branches.missing).toEqual({
      commands: [register, { args: ["mcp", "get", "ast"] }],
    });
    expect(claude.branches.current).toEqual({ commands: [] });
    expect(claude.branches.conflict).toEqual({ stop: "AGENT_MCP_CONFLICT" });
    expect(claude.branches.repairable).toMatchObject({
      commands: [
        { args: ["mcp", "get", "ast"] },
        { args: ["mcp", "remove", "ast", "--scope", "user"] },
        register,
        { args: ["mcp", "get", "ast"] },
      ],
      recovery: {
        commands: [
          { args: ["mcp", "get", "ast"] },
          { args: register.args.filter((arg) => arg !== "--env" && !arg.startsWith("AST_MCP")) },
          { args: ["mcp", "get", "ast"] },
        ],
      },
    });

    const hermes = agentPlan(plan, "hermes");
    expect(hermes.cwd).toBe(process.cwd());
    expect(hermes.inspect).toEqual([
      { args: ["mcp", "list"] },
      { args: ["config", "get", "mcp_servers.ast", "--json"], conditional: true },
      { args: ["mcp", "test", "ast"], conditional: true },
    ]);
    const hermesMissing = hermes.branches.missing;
    expect(hermesMissing).toBeDefined();
    expect("commands" in hermesMissing! && hermesMissing.commands[0]).toMatchObject({
      stdin: "\n",
    });

    const opencode = agentPlan(plan, "opencode");
    const configPath = path.join(fake.root, "home", ".config", "opencode", "opencode.json");
    expect(opencode.inspect).toEqual([
      { args: ["debug", "config", "--pure"], isolated_config: true },
    ]);
    expect(opencode.branches.missing).toEqual({
      writes: [configPath],
      commands: [
        { args: ["debug", "config", "--pure"], isolated_config: true },
        { args: ["mcp", "list", "--pure"], isolated_config: true },
      ],
    });
    expect(plan.files).toContainEqual({
      path: configPath,
      asset: "mcp_config",
      status: "installed",
      conditional: true,
    });
  });

  it("runs Claude Code from the project root at a project scope", async () => {
    const fake = await createEnvironment();

    const plan = await dryRun(fake, ["claude"], {
      scope: "project",
      projectRoot: fake.projectRoot,
      skipGuidance: true,
    });

    expect(plan.scope).toBe("project");
    expect(agentPlan(plan, "claude").cwd).toBe(fake.projectRoot);
    expect(new Set(plan.files.map((file) => file.asset))).toEqual(new Set(["skill"]));
    expect(plan.files.every((file) => file.path.startsWith(fake.projectRoot))).toBe(true);
  });

  it("plans no file for a skipped asset", async () => {
    const fake = await createEnvironment();

    const plan = await dryRun(fake, ["claude", "hermes"], { skipSkill: true, skipGuidance: true });

    expect(plan.files).toEqual([]);
  });

  it.each<[string, AgentId[], Partial<Parameters<typeof planAgentSetup>[0]>]>([
    ["at user scope", ["claude", "hermes", "opencode", "gemini"], {}],
    ["at project scope", ["claude"], { scope: "project", skipGuidance: true }],
  ])(
    "matches the files and commands of the real run in a fresh environment %s",
    async (_label, agents, extra) => {
      const fake = await createEnvironment();
      const options = { ...extra, ...(extra.scope ? { projectRoot: fake.projectRoot } : {}) };

      const plan = await dryRun(fake, agents, options);
      const result = await realRun(fake, agents, options);

      const key = (write: { path: string; asset: string; status: string }) =>
        `${write.asset} ${write.status} ${write.path}`;
      expect(result.physical_writes.map(key).sort()).toEqual(
        plan.files
          .filter((file) => file.status !== "unchanged")
          .map(key)
          .sort(),
      );
      const invocations = await readInvocations(fake.invocationLog);
      for (const agent of agents) {
        const item = agentPlan(plan, agent);
        const executed = invocations.filter((entry) => entry.client === agent);
        expect(executed[0]?.args).toEqual(item.version_check.args);
        const mcpCommands = executed.slice(1);
        expect(mcpCommands.length).toBeGreaterThan(0);
        expect(
          isSubsequence(
            mcpCommands.map((entry) => entry.args),
            branchArgs(item, "missing"),
          ),
        ).toBe(true);
        // The temporary directory is a placeholder: the real run creates a new one.
        if (item.cwd !== "<temporary directory>") {
          for (const entry of mcpCommands) expect(entry.cwd).toBe(item.cwd);
        }
      }
    },
  );

  it("matches the commands of the real run for a repairable registration", async () => {
    const fake = await createEnvironment();
    await writeFile(
      fake.environment.FAKE_CLAUDE_STATE!,
      JSON.stringify({ command: process.execPath, entry: fake.serverEntryPath }),
    );
    const options = { skipSkill: true, skipGuidance: true };

    const plan = await dryRun(fake, ["claude"], options);
    await realRun(fake, ["claude"], options);

    const executed = (await readInvocations(fake.invocationLog)).slice(1);
    expect(executed.map((entry) => entry.args)).toEqual(
      branchArgs(agentPlan(plan, "claude"), "repairable"),
    );
  });

  it("reports an agent missing from PATH like the real detection gate without spawning", async () => {
    const fake = await createEnvironment();
    // Only the fake clients, so no Codex CLI installed next to Node.js is found.
    const environment = { ...fake.environment, PATH: path.join(fake.root, "bin") };

    const located = await locateInstalledAgents({
      environment,
      agents: ["codex"],
    });
    const detected = await detectInstalledAgents({
      environment,
      agents: ["codex"],
    });

    expect(located).toEqual(detected);
    expect(() => resolveAgentSelection(["codex"], located)).toThrow(
      "Codex CLI: Not found in PATH.",
    );
    await expect(
      planAgentSetup({ ...fake.base, environment, agents: ["codex"], detections: located }),
    ).rejects.toMatchObject({ code: "AGENT_NOT_INSTALLED" });
  });

  it("locates an installed agent without running its version command", async () => {
    const fake = await createEnvironment();

    const located = await locateInstalledAgents({
      environment: fake.environment,
      agents: ["claude"],
    });

    expect(located).toEqual([
      {
        id: "claude",
        label: "Claude Code",
        installed: true,
        executable: path.join(fake.root, "bin", "claude"),
      },
    ]);
    expect(await readInvocations(fake.invocationLog)).toEqual([]);
  });

  it("keeps every usage rule of the real run", async () => {
    const fake = await createEnvironment();
    const detections = await locateInstalledAgents({
      environment: fake.environment,
      agents: ["claude", "hermes"],
    });

    await expect(
      planAgentSetup({
        ...fake.base,
        agents: ["claude", "hermes"],
        detections,
        scope: "project",
        projectRoot: fake.projectRoot,
        skipGuidance: true,
      }),
    ).rejects.toMatchObject({ code: "SETUP_SCOPE_UNSUPPORTED" });
  });
});
