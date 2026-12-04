import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AGENT_IDS,
  AGENT_TARGETS,
  classifyAgentVersion,
  getAgentTarget,
  inspectAgentFixture,
  type AgentTargetId,
  type AgentTargetRuntime,
} from "../src/services/agent-targets.js";
import { toolCatalog } from "../src/tools/catalog.js";

afterEach(() => {
  vi.doUnmock("../src/tools/catalog.js");
  vi.resetModules();
});

describe("agent target registry", () => {
  it("keeps compatibility at 12 required tools and six optional tools", () => {
    expect(toolCatalog.compatibility.required).toHaveLength(12);
    expect(toolCatalog.compatibility.optional).toEqual([
      "ast_get_project_status",
      "ast_explore",
      "ast_get_impact",
      "ast_get_file",
      "ast_get_conflicts",
      "ast_resolve_conflicts",
    ]);
  });

  it("derives the Hermes minimum from the catalog required projection", async () => {
    vi.resetModules();
    vi.doMock("../src/tools/catalog.js", () => ({
      toolCatalog: { compatibility: { required: ["ast_catalog_required"] } },
    }));
    const { inspectAgentFixture: inspectCatalogFixture } =
      await import("../src/services/agent-targets.js");

    await expect(
      inspectCatalogFixture(
        "hermes",
        [
          { exitCode: 0, stdout: "ast stdio all enabled", stderr: "" },
          {
            exitCode: 0,
            stdout: JSON.stringify({
              command: "/node",
              args: ["/package/dist/index.js"],
              env: { AST_MCP_APPLY_GUARD: "allow" },
            }),
            stderr: "",
          },
          { exitCode: 0, stdout: "ast_catalog_required", stderr: "" },
        ],
        { nodeExecutable: "/node", serverEntryPath: "/package/dist/index.js" },
      ),
    ).resolves.toEqual({ status: "current" });
  });
  describe("Hermes on a host without authenticated publication", () => {
    const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
    afterEach(() => Object.defineProperty(process, "platform", platform));

    const required = toolCatalog.compatibility.required.filter(
      (tool) => tool !== "ast_apply_operation",
    );
    const inspectHermes = (env: Record<string, string> | undefined, listedTools: string[]) =>
      inspectAgentFixture(
        "hermes",
        [
          { exitCode: 0, stdout: "ast stdio all enabled", stderr: "" },
          {
            exitCode: 0,
            stdout: JSON.stringify({
              command: "/node",
              args: ["/package/dist/index.js"],
              ...(env === undefined ? {} : { env }),
            }),
            stderr: "",
          },
          { exitCode: 0, stdout: listedTools.join("\n"), stderr: "" },
        ],
        { nodeExecutable: "/node", serverEntryPath: "/package/dist/index.js" },
      );

    it("accepts a guarded registration that does not list the apply tool", async () => {
      Object.defineProperty(process, "platform", { ...platform, value: "win32" });
      await expect(inspectHermes({ AST_MCP_APPLY_GUARD: "allow" }, required)).resolves.toEqual({
        status: "current",
      });
    });

    it("still classifies a registration without the guard as repairable", async () => {
      Object.defineProperty(process, "platform", { ...platform, value: "darwin" });
      await expect(inspectHermes(undefined, required)).resolves.toEqual({
        status: "repairable",
      });
    });
  });

  it("keeps the supported targets ordered and uniquely addressable", () => {
    expect(AGENT_IDS).toEqual(["claude", "hermes", "opencode", "codex", "gemini", "copilot"]);
    expect(new Set(AGENT_TARGETS.map((target) => target.id)).size).toBe(AGENT_TARGETS.length);
    expect(AGENT_TARGETS.map((target) => target.skillTarget)).toEqual([
      "claude",
      "hermes",
      "agents",
      "agents",
      "agents",
      "agents",
    ]);
  });

  it("fails closed on unknown versions and enforces the OpenCode minimum", () => {
    expect(classifyAgentVersion("opencode", "1.18.18")).toMatchObject({ status: "compatible" });
    expect(classifyAgentVersion("opencode", "1.18.17")).toMatchObject({
      status: "incompatible",
      reason: expect.stringContaining("1.18.18"),
    });
    expect(classifyAgentVersion("codex", "codex-cli unknown")).toMatchObject({
      status: "incompatible",
    });
    expect(classifyAgentVersion("gemini", "0.39.1")).toMatchObject({ status: "compatible" });
    expect(classifyAgentVersion("copilot", "0.0.356")).toMatchObject({ status: "compatible" });
    expect(classifyAgentVersion("copilot", "GitHub Copilot CLI 1.0.79.")).toEqual({
      status: "compatible",
      contract: "copilot-mcp-v1",
      version: "1.0.79",
    });
  });

  it("uses tested structured contracts and fail-closes unknown evidence", async () => {
    const context = { nodeExecutable: "/node", serverEntryPath: "/package/dist/index.js" };
    const legacyCodex = await inspectAgentFixture(
      "codex",
      [
        {
          exitCode: 0,
          stdout: JSON.stringify({
            name: "ast",
            transport: { type: "stdio", command: "/node", args: ["/package/dist/index.js"] },
          }),
          stderr: "",
        },
      ],
      context,
    );
    const copilotUnknown = await inspectAgentFixture(
      "copilot",
      [{ exitCode: 0, stdout: "ast is probably configured", stderr: "" }],
      context,
    );
    const codex = await inspectAgentFixture(
      "codex",
      [
        {
          exitCode: 0,
          stdout: JSON.stringify({
            name: "ast",
            transport: {
              type: "stdio",
              command: "/node",
              args: ["/package/dist/index.js"],
              env: { AST_MCP_APPLY_GUARD: "allow" },
            },
          }),
          stderr: "",
        },
      ],
      context,
    );
    const topLevelCodex = await inspectAgentFixture(
      "codex",
      [
        {
          exitCode: 0,
          stdout: JSON.stringify({
            name: "ast",
            type: "stdio",
            command: "/node",
            args: ["/package/dist/index.js"],
            env: { AST_MCP_APPLY_GUARD: "allow" },
          }),
          stderr: "",
        },
      ],
      context,
    );
    const legacyCopilot = await inspectAgentFixture(
      "copilot",
      [
        {
          exitCode: 0,
          stdout: JSON.stringify({
            ast: {
              tools: ["*"],
              type: "local",
              command: "/node",
              args: ["/package/dist/index.js"],
              source: "user",
              enabled: true,
            },
          }),
          stderr: "",
        },
      ],
      context,
    );
    const guardedDifferently = await inspectAgentFixture(
      "codex",
      [
        {
          exitCode: 0,
          stdout: JSON.stringify({
            name: "ast",
            transport: {
              command: "/node",
              args: ["/package/dist/index.js"],
              env: { AST_MCP_APPLY_GUARD: "deny" },
            },
          }),
          stderr: "",
        },
      ],
      context,
    );
    const copilot = await inspectAgentFixture(
      "copilot",
      [
        {
          exitCode: 0,
          stdout: JSON.stringify({
            ast: {
              tools: ["*"],
              type: "local",
              command: "/node",
              args: ["/package/dist/index.js"],
              env: { AST_MCP_APPLY_GUARD: "allow" },
              source: "user",
              enabled: true,
            },
          }),
          stderr: "",
        },
      ],
      context,
    );
    const legacyHermes = await inspectAgentFixture(
      "hermes",
      [
        { exitCode: 0, stdout: "ast stdio all enabled", stderr: "" },
        {
          exitCode: 0,
          stdout: JSON.stringify({ command: "/node", args: ["/package/dist/index.js"] }),
          stderr: "",
        },
        {
          exitCode: 0,
          stdout:
            "ast_list_files ast_get_outline ast_get_symbol_source ast_search_symbols ast_find_references ast_find_test_candidates ast_get_diagnostics ast_rename_symbol ast_replace_symbol_body ast_scaffold_class ast_get_operation_preview",
          stderr: "",
        },
      ],
      context,
    );

    expect(legacyCodex).toEqual({ status: "repairable" });
    expect(codex).toEqual({ status: "current" });
    expect(topLevelCodex).toEqual({ status: "current" });
    expect(legacyCopilot).toEqual({ status: "repairable" });
    expect(copilot).toEqual({ status: "current" });
    expect(guardedDifferently).toMatchObject({ status: "conflict" });
    expect(legacyHermes).toEqual({ status: "repairable" });
    expect(copilotUnknown).toMatchObject({ status: "error", operation: "MCP inspection" });
  });

  it("fails closed instead of repairing malformed or unauthenticated registrations", async () => {
    const context = { nodeExecutable: "/node", serverEntryPath: "/package/dist/index.js" };
    const codexFixtures = [
      { transport: { type: "http", command: "/node", args: [context.serverEntryPath] } },
      {
        transport: { type: "stdio", command: "/node", args: [context.serverEntryPath], env: null },
      },
      { transport: { type: "stdio", command: "/node", args: [context.serverEntryPath], env: [] } },
      {
        transport: {
          type: "stdio",
          command: "/node",
          args: [context.serverEntryPath],
          env: "AST_MCP_APPLY_GUARD=allow",
        },
      },
    ];
    for (const fixture of codexFixtures) {
      await expect(
        inspectAgentFixture(
          "codex",
          [{ exitCode: 0, stdout: JSON.stringify({ name: "ast", ...fixture }), stderr: "" }],
          context,
        ),
      ).resolves.toMatchObject({ status: "conflict" });
    }

    await expect(
      inspectAgentFixture(
        "claude",
        [
          {
            exitCode: 0,
            stdout: `ast:\n  Scope: Project config\n  Status: Connected\n  Type: stdio\n  Command: /node\n  Args: /another/server.js`,
            stderr: "",
          },
        ],
        context,
      ),
    ).resolves.toMatchObject({ status: "conflict" });

    await expect(
      inspectAgentFixture(
        "hermes",
        [
          { exitCode: 0, stdout: "ast stdio all enabled", stderr: "" },
          {
            exitCode: 0,
            stdout: JSON.stringify({ command: "/custom/server", args: ["other.js"] }),
            stderr: "",
          },
        ],
        context,
      ),
    ).resolves.toMatchObject({ status: "conflict" });

    await expect(
      inspectAgentFixture(
        "hermes",
        [
          { exitCode: 0, stdout: "ast stdio all enabled", stderr: "" },
          { exitCode: 2, stdout: "", stderr: "config evidence unavailable" },
        ],
        context,
      ),
    ).resolves.toMatchObject({ status: "conflict" });
  });

  it("distinguishes repairable legacy Claude and Gemini registrations from current ones", async () => {
    const context = { nodeExecutable: "/node", serverEntryPath: "/package/dist/index.js" };
    const claudeBase = `ast:
  Scope: User config (available in all your projects)
  Status: ✔ Connected
  Type: stdio
  Command: /node
  Args: /package/dist/index.js`;
    const geminiBase = "ast Connected command: /node, args: [/package/dist/index.js]";

    await expect(
      inspectAgentFixture("claude", [{ exitCode: 0, stdout: claudeBase, stderr: "" }], context),
    ).resolves.toEqual({ status: "repairable" });
    await expect(
      inspectAgentFixture(
        "claude",
        [
          {
            exitCode: 0,
            stdout: `${claudeBase}\n  Environment:\n    AST_MCP_APPLY_GUARD=allow`,
            stderr: "",
          },
        ],
        context,
      ),
    ).resolves.toEqual({ status: "current" });
    await expect(
      inspectAgentFixture("gemini", [{ exitCode: 0, stdout: geminiBase, stderr: "" }], context),
    ).resolves.toEqual({ status: "repairable" });
    await expect(
      inspectAgentFixture(
        "gemini",
        [
          {
            exitCode: 0,
            stdout: `${geminiBase}, env: AST_MCP_APPLY_GUARD=allow`,
            stderr: "",
          },
        ],
        context,
      ),
    ).resolves.toEqual({ status: "current" });
  });

  it("classifies Gemini trust separately and emits exact registration commands", async () => {
    const calls: string[][] = [];
    const runtime: AgentTargetRuntime = {
      async run(args) {
        calls.push([...args]);
        return {
          exitCode: 0,
          stdout: "MCP servers are disabled in untrusted folders. Trust this folder to continue.\n",
          stderr: "",
        };
      },
    };
    const context = { nodeExecutable: "/node", serverEntryPath: "/package/dist/index.js" };
    const inspection = await getAgentTarget("gemini").mcp.inspect(runtime, context);
    await getAgentTarget("gemini").mcp.register(runtime, context);

    expect(inspection).toMatchObject({ status: "blocked_untrusted_folder" });
    expect(calls).toEqual([
      ["mcp", "list"],
      [
        "mcp",
        "add",
        "ast",
        "--env",
        "AST_MCP_APPLY_GUARD=allow",
        "/node",
        "/package/dist/index.js",
        "--scope",
        "user",
      ],
    ]);
  });

  it("uses Copilot's separator-based registration syntax", async () => {
    const calls: string[][] = [];
    await getAgentTarget("copilot").mcp.register(
      {
        async run(args) {
          calls.push([...args]);
          return { exitCode: 0, stdout: "Added MCP server ast", stderr: "" };
        },
      },
      { nodeExecutable: "/node", serverEntryPath: "/package/dist/index.js" },
    );

    expect(calls).toEqual([
      [
        "mcp",
        "add",
        "ast",
        "--env",
        "AST_MCP_APPLY_GUARD=allow",
        "--",
        "/node",
        "/package/dist/index.js",
      ],
    ]);
  });

  it("describes executable discovery and MCP registration per target", () => {
    const claude = getAgentTarget("claude");
    const hermes = getAgentTarget("hermes");

    expect(claude).toMatchObject({ label: "Claude Code", command: "claude" });
    expect(hermes).toMatchObject({ label: "Hermes", command: "hermes" });
    expect(claude.mcp).not.toBe(hermes.mcp);
    expect(claude.mcp.registrationAccepted({ exitCode: 0, stdout: "", stderr: "" })).toBe(true);
    expect(
      hermes.mcp.registrationAccepted({
        exitCode: 0,
        stdout: "✓ Saved 'ast' (16/16 tools enabled)",
        stderr: "",
      }),
    ).toBe(true);
    expect(
      hermes.mcp.registrationAccepted({ exitCode: 0, stdout: "saved another", stderr: "" }),
    ).toBe(false);
  });

  it("keeps AgentTargetId closed over the registry", () => {
    const ids: AgentTargetId[] = [...AGENT_IDS];
    expect(ids.map((id) => getAgentTarget(id).id)).toEqual(ids);
  });
});

describe("MCP command descriptors", () => {
  const context = { nodeExecutable: "/node", serverEntryPath: "/package/dist/index.js" };
  const commandsFor = (id: AgentTargetId) => {
    const commands = getAgentTarget(id).mcp.commands;
    if (!commands) throw new Error(`No MCP command builders for ${id}`);
    return commands;
  };

  it("builds Claude commands with the user scope", () => {
    const claude = commandsFor("claude");
    expect(claude.inspectCommands(context)).toEqual([{ args: ["mcp", "get", "ast"] }]);
    expect(claude.registerCommand(context)).toEqual({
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
        "/node",
        "/package/dist/index.js",
      ],
    });
    expect(claude.registerLegacyCommand(context)).toEqual({
      args: [
        "mcp",
        "add",
        "--scope",
        "user",
        "--transport",
        "stdio",
        "ast",
        "--",
        "/node",
        "/package/dist/index.js",
      ],
    });
    expect(claude.unregisterCommand(context)).toEqual({
      args: ["mcp", "remove", "ast", "--scope", "user"],
    });
  });

  it("builds Hermes commands with a newline on registration stdin", () => {
    const hermes = commandsFor("hermes");
    expect(hermes.inspectCommands(context)).toEqual([
      { args: ["mcp", "list"] },
      { args: ["config", "get", "mcp_servers.ast", "--json"] },
      { args: ["mcp", "test", "ast"] },
    ]);
    expect(hermes.registerCommand(context)).toEqual({
      args: [
        "mcp",
        "add",
        "ast",
        "--command",
        "/node",
        "--env",
        "AST_MCP_APPLY_GUARD=allow",
        "--args",
        "/package/dist/index.js",
      ],
      stdin: "\n",
    });
    expect(hermes.registerLegacyCommand(context)).toEqual({
      args: ["mcp", "add", "ast", "--command", "/node", "--args", "/package/dist/index.js"],
      stdin: "\n",
    });
    expect(hermes.unregisterCommand(context)).toEqual({ args: ["mcp", "remove", "ast"] });
  });

  it.each(["codex", "copilot"] as const)("builds %s separator-based commands", (id) => {
    const commands = commandsFor(id);
    expect(commands.inspectCommands(context)).toEqual([{ args: ["mcp", "get", "ast", "--json"] }]);
    expect(commands.registerCommand(context)).toEqual({
      args: [
        "mcp",
        "add",
        "ast",
        "--env",
        "AST_MCP_APPLY_GUARD=allow",
        "--",
        "/node",
        "/package/dist/index.js",
      ],
    });
    expect(commands.registerLegacyCommand(context)).toEqual({
      args: ["mcp", "add", "ast", "--", "/node", "/package/dist/index.js"],
    });
    expect(commands.unregisterCommand(context)).toEqual({ args: ["mcp", "remove", "ast"] });
  });

  it("builds Gemini commands with the user scope", () => {
    const gemini = commandsFor("gemini");
    expect(gemini.inspectCommands(context)).toEqual([{ args: ["mcp", "list"] }]);
    expect(gemini.registerCommand(context)).toEqual({
      args: [
        "mcp",
        "add",
        "ast",
        "--env",
        "AST_MCP_APPLY_GUARD=allow",
        "/node",
        "/package/dist/index.js",
        "--scope",
        "user",
      ],
    });
    expect(gemini.registerLegacyCommand(context)).toEqual({
      args: ["mcp", "add", "ast", "/node", "/package/dist/index.js", "--scope", "user"],
    });
    expect(gemini.unregisterCommand(context)).toEqual({
      args: ["mcp", "remove", "ast", "--scope", "user"],
    });
  });

  it("leaves OpenCode without CLI command builders", () => {
    expect(getAgentTarget("opencode").mcp.commands).toBeUndefined();
  });

  it.each(["claude", "hermes", "codex", "copilot", "gemini"] as const)(
    "executes exactly the described %s commands",
    async (id) => {
      const calls: { args: string[]; input?: string }[] = [];
      const runtime: AgentTargetRuntime = {
        async run(args, input) {
          calls.push(input === undefined ? { args: [...args] } : { args: [...args], input });
          return { exitCode: 0, stdout: "", stderr: "" };
        },
      };
      const { mcp } = getAgentTarget(id);
      const commands = commandsFor(id);
      await mcp.register(runtime, context);
      await mcp.registerLegacy(runtime, context);
      await mcp.unregister(runtime, context);
      expect(calls).toEqual(
        [
          commands.registerCommand(context),
          commands.registerLegacyCommand(context),
          commands.unregisterCommand(context),
        ].map((command) =>
          command.stdin === undefined
            ? { args: command.args }
            : { args: command.args, input: command.stdin },
        ),
      );
    },
  );
});

describe("Claude MCP scopes", () => {
  const base = { nodeExecutable: "/node", serverEntryPath: "/package/dist/index.js" };
  const claude = () => getAgentTarget("claude").mcp.commands!;
  const labels = {
    user: "User config (available in all your projects)",
    local: "Local config (private to you in this project)",
    project: "Project config (shared via .mcp.json)",
  } as const;
  type Scope = keyof typeof labels;
  const entry = (
    scope: Scope,
    options: { entry?: string; guard?: string | null } = {},
  ): { exitCode: number; stdout: string; stderr: string } => ({
    exitCode: 0,
    stdout: `ast:
  Scope: ${labels[scope]}
  Status: ✔ Connected
  Type: stdio
  Command: /node
  Args: ${options.entry ?? base.serverEntryPath}${
    options.guard === null
      ? ""
      : `\n  Environment:\n    AST_MCP_APPLY_GUARD=${options.guard ?? "allow"}`
  }`,
    stderr: "",
  });
  const inspect = (
    requested: Scope,
    result: { exitCode: number; stdout: string; stderr: string },
  ) => inspectAgentFixture("claude", [result], { ...base, scope: requested });

  it.each(["local", "project"] as const)("builds Claude commands at the %s scope", (scope) => {
    const context = { ...base, scope };
    expect(claude().inspectCommands(context)).toEqual([{ args: ["mcp", "get", "ast"] }]);
    expect(claude().registerCommand(context).args.slice(0, 4)).toEqual([
      "mcp",
      "add",
      "--scope",
      scope,
    ]);
    expect(claude().registerLegacyCommand(context).args.slice(0, 4)).toEqual([
      "mcp",
      "add",
      "--scope",
      scope,
    ]);
    expect(claude().unregisterCommand(context)).toEqual({
      args: ["mcp", "remove", "ast", "--scope", scope],
    });
  });

  it("keeps Gemini at the user scope whatever scope the context carries", () => {
    const gemini = getAgentTarget("gemini").mcp.commands!;
    expect(gemini.registerCommand({ ...base, scope: "project" }).args).toContain("user");
    expect(gemini.unregisterCommand({ ...base, scope: "project" })).toEqual({
      args: ["mcp", "remove", "ast", "--scope", "user"],
    });
  });

  it("runs unregister at the context scope", async () => {
    const calls: string[][] = [];
    await getAgentTarget("claude").mcp.unregister(
      {
        async run(args) {
          calls.push([...args]);
          return { exitCode: 0, stdout: "", stderr: "" };
        },
      },
      { ...base, scope: "local" },
    );
    expect(calls).toEqual([["mcp", "remove", "ast", "--scope", "local"]]);
  });

  describe("classification when the reported scope equals the requested scope", () => {
    it.each(["user", "local", "project"] as const)(
      "classifies a %s entry as today",
      async (scope) => {
        await expect(inspect(scope, entry(scope))).resolves.toEqual({ status: "current" });
        await expect(inspect(scope, entry(scope, { guard: null }))).resolves.toEqual({
          status: "repairable",
        });
        await expect(inspect(scope, entry(scope, { entry: "/another.js" }))).resolves.toEqual({
          status: "conflict",
          detail: `The existing ${scope}-scoped 'ast' registration does not match this package.`,
        });
      },
    );
  });

  describe("classification when a higher-precedence scope is reported", () => {
    it.each([
      ["user", "local"],
      ["user", "project"],
      ["project", "local"],
    ] as const)(
      "treats a requested %s scope shadowed by a %s entry with the same entry point as current",
      async (requested, reported) => {
        await expect(inspect(requested, entry(reported))).resolves.toEqual({
          status: "current",
          shadowedBy: reported,
        });
        await expect(inspect(requested, entry(reported, { guard: null }))).resolves.toEqual({
          status: "current",
          shadowedBy: reported,
        });
      },
    );

    it.each([
      ["user", "local"],
      ["project", "local"],
    ] as const)(
      "reports a conflict when a %s scope is shadowed by a %s entry that is not a connected stdio server",
      async (requested, reported) => {
        const connected = entry(reported);
        for (const stdout of [
          connected.stdout.replace("✔ Connected", "✘ Failed to connect"),
          connected.stdout.replace("Type: stdio", "Type: sse"),
        ]) {
          await expect(inspect(requested, { ...connected, stdout })).resolves.toMatchObject({
            status: "conflict",
          });
        }
      },
    );

    it.each([
      ["user", "local"],
      ["user", "project"],
      ["project", "local"],
    ] as const)(
      "reports a conflict when a %s scope is shadowed by a foreign %s entry",
      async (requested, reported) => {
        const inspection = await inspect(requested, entry(reported, { entry: "/another.js" }));
        expect(inspection).toMatchObject({ status: "conflict" });
        expect(inspection.status === "conflict" && inspection.detail).toContain(
          `${reported}-scoped`,
        );
        expect(inspection.status === "conflict" && inspection.detail).toContain(requested);
      },
    );
  });

  describe("classification when a lower-precedence scope is reported", () => {
    it.each([
      ["local", "user"],
      ["local", "project"],
      ["project", "user"],
    ] as const)(
      "treats a requested %s scope as missing behind a %s entry",
      async (requested, reported) => {
        await expect(inspect(requested, entry(reported))).resolves.toEqual({ status: "missing" });
        await expect(
          inspect(requested, entry(reported, { entry: "/another.js" })),
        ).resolves.toEqual({ status: "missing" });
      },
    );
  });

  it("keeps an unknown scope label a conflict", async () => {
    const result = entry("user");
    await expect(
      inspect("user", { ...result, stdout: result.stdout.replace(labels.user, "Dynamic config") }),
    ).resolves.toMatchObject({ status: "conflict" });
  });

  it("defaults the requested scope to user", async () => {
    await expect(inspectAgentFixture("claude", [entry("local")], base)).resolves.toEqual({
      status: "current",
      shadowedBy: "local",
    });
    await expect(inspectAgentFixture("claude", [entry("user")], base)).resolves.toEqual({
      status: "current",
    });
  });
});
