# Stability contracts

This document lists what programmatic consumers can rely on: the JSON that `ast-tool setup`,
`uninstall`, `doctor`, and `guidance` print, their error codes and exit codes, and the MCP tool
names. It also states how incompatible changes are announced.

## Policy

The project is pre-1.0 (`0.y.z`). It still promises:

- **Patch releases never break** any documented contract.
- **Removing or renaming** a documented JSON field, a documented error code, an exit code
  meaning, or an MCP tool name happens only in a minor release (`0.y`), and always under a
  `### Breaking` section in that release's [CHANGELOG](../CHANGELOG.md) entry, with what changed
  and what consumers must do.
- **Additions** (new fields, new error codes, new commands, new tools, new optional arguments)
  can ship in any release and are not breaking. Consumers must ignore unknown fields.
- Undocumented fields and behaviour are not covered. A field or code is documented when it
  appears in this file.

## MCP tool names

The tool names are the contract. Prompts and clients may route by name.

`ast_list_files`, `ast_get_project_status`, `ast_explore`, `ast_get_file`, `ast_get_outline`,
`ast_get_symbol_source`, `ast_search_symbols`, `ast_find_references`, `ast_get_impact`,
`ast_find_test_candidates`, `ast_get_diagnostics`, `ast_rename_symbol`,
`ast_replace_symbol_body`, `ast_scaffold_class`, `ast_get_operation_preview`,
`ast_apply_operation`.

The `tools/list` result legitimately varies in exactly two ways. Neither is a breaking change:

| Condition                                                                 | Effect                                                                                                                                                 |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `AST_MCP_APPLY_GUARD` is not `allow` (absent, `deny`, or any other value) | `ast_apply_operation` is not listed. The apply guard is deny-by-default.                                                                               |
| The platform is not Linux                                                 | `ast_apply_operation` is not listed, even with `AST_MCP_APPLY_GUARD=allow`. Authenticated publication is Linux-only; see [support policy](support.md). |

Every other tool is always listed.

## CLI output

Applies to every `ast-tool` command.

| Outcome | Stream | Content                                                                                   |
| ------- | ------ | ----------------------------------------------------------------------------------------- |
| Success | stdout | One JSON document and a newline. `ast-tool run --output-format toon` prints TOON instead. |
| Error   | stderr | One JSON error envelope and a newline. Nothing is printed on stdout.                      |

Interactive `setup` draws its prompt on stderr.

`doctor` can exit `1` or `2` either with a result on stdout or with an error envelope on stderr, such as `USAGE`; check which stream has the document.

### Exit codes

| Exit | Meaning                                                                                                                   |
| ---- | ------------------------------------------------------------------------------------------------------------------------- |
| `0`  | Success. For `doctor`: status `healthy`.                                                                                  |
| `1`  | The command failed at run time (error envelope on stderr). For `doctor`: status `degraded`, result on stdout.             |
| `2`  | Invalid invocation or input, such as `USAGE` (error envelope on stderr). For `doctor`: status `failed`, result on stdout. |

### Error envelope

```json
{
  "status": "error",
  "command": "setup",
  "code": "AGENT_MCP_CONFLICT",
  "message": "...",
  "details": {}
}
```

| Field     | Type           | Notes                                                                                                         |
| --------- | -------------- | ------------------------------------------------------------------------------------------------------------- |
| `status`  | `"error"`      | Always.                                                                                                       |
| `command` | string or null | The command name, such as `setup` or `cache inspect`. `null` when no command applies or for `INTERNAL_ERROR`. |
| `code`    | string         | Machine-readable error code. Switch on this, not on `message`.                                                |
| `message` | string         | Human-readable text; not stable.                                                                              |
| `details` | object         | Optional. Its fields are covered only where this file lists them for a code.                                  |
| `step_id` | string         | Optional; batch commands only.                                                                                |

Codes every command can return:

| Code             | Exit | Meaning                                               |
| ---------------- | ---- | ----------------------------------------------------- |
| `USAGE`          | 2    | Unknown command, or invalid or conflicting arguments. |
| `ENCODING_ERROR` | 1    | The result could not be serialized.                   |
| `OUTPUT_LIMIT`   | 1    | The serialized result exceeds the output byte limit.  |
| `INTERNAL_ERROR` | 1    | An unexpected failure; `command` is `null`.           |

## `ast-tool setup`

### Result

```json
{
  "version": 2,
  "status": "ok",
  "command": "setup",
  "server": { "name": "ast", "command": "/path/to/node", "args": ["/path/to/dist/index.js"] },
  "agents": [
    {
      "agent": "claude",
      "executable": "...",
      "version": "...",
      "mcp": "configured",
      "skill": "installed",
      "guidance": "installed"
    }
  ],
  "correlation_id": "...",
  "physical_writes": [{ "path": "...", "asset": "skill", "status": "installed" }]
}
```

| Field                      | Type                                                         | Notes                                                                                          |
| -------------------------- | ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| `version`                  | `2`                                                          | Result schema version.                                                                         |
| `status`                   | `"ok"`                                                       |                                                                                                |
| `command`                  | `"setup"`                                                    |                                                                                                |
| `server`                   | `{ name: "ast", command, args: [entry] }`                    | The registered stdio server.                                                                   |
| `agents[].agent`           | `claude`, `hermes`, `opencode`, `codex`, `gemini`, `copilot` |                                                                                                |
| `agents[].executable`      | string                                                       | Client executable found on `PATH`.                                                             |
| `agents[].version`         | string                                                       | Optional; the client's version output.                                                         |
| `agents[].mcp`             | `configured`, `unchanged`                                    |                                                                                                |
| `agents[].skill`           | `installed`, `updated`, `unchanged`                          | Absent with `--no-skill`.                                                                      |
| `agents[].guidance`        | `installed`, `updated`, `unchanged`, `skill_only`            | Absent with `--no-guidance`, and for `skill_only` clients (Hermes, Copilot) with `--no-skill`. |
| `scope`                    | `local`, `project`                                           | Present only with `--scope local` or `--scope project`.                                        |
| `correlation_id`           | string                                                       | Identifies this run in diagnostics.                                                            |
| `physical_writes[]`        | `{ path, asset, status }`                                    | Files actually written. Empty on a complete replay.                                            |
| `physical_writes[].asset`  | `skill`, `guidance`, `mcp_config`                            |                                                                                                |
| `physical_writes[].status` | `installed`, `updated`                                       |                                                                                                |

Interactive setup cancelled with no client selected prints
`{ "status": "cancelled", "command": "setup", "agents": [] }`.

### `--dry-run` result

Same `version`, `status`, `command`, `server`, and `scope` as above, plus:

| Field                    | Type                                    | Notes                                                                                                                        |
| ------------------------ | --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `dry_run`                | `true`                                  |                                                                                                                              |
| `files[]`                | `{ path, asset, status, conditional? }` | Every file setup would manage. `status` is `installed`, `updated`, or `unchanged`; `unchanged` files are not written.        |
| `files[].conditional`    | `true`                                  | Optional; the file is written only on the agent's `missing` branch (OpenCode configuration).                                 |
| `agents[].agent`         | agent id                                |                                                                                                                              |
| `agents[].executable`    | string                                  |                                                                                                                              |
| `agents[].version_check` | command with `cwd`                      | Runs first.                                                                                                                  |
| `agents[].cwd`           | string                                  | Where the MCP commands run. `"<temporary directory>"` stands for the empty directory a user-scope Claude Code setup creates. |
| `agents[].inspect[]`     | command                                 | Ordered inspection commands.                                                                                                 |
| `agents[].branches`      | map of inspection status to branch      | Keys: `missing`, `repairable`, `current`, `conflict`, and for Gemini CLI `blocked_untrusted_folder`.                         |

A command is `{ args, stdin?, conditional?, isolated_config? }`. A branch is either
`{ writes?, commands, recovery? }`, where `recovery` is `{ commands }`, or `{ stop: <error code> }`.

The result carries no `correlation_id` and no `physical_writes`.

### Error codes

All exit `1` except `USAGE` (exit `2`).

| Code                         | Meaning                                                                                                   | `details`                                                                                                  |
| ---------------------------- | --------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `USAGE`                      | Invalid or conflicting options, a missing `--project-root` directory, or interactive setup without a TTY. |                                                                                                            |
| `SETUP_NO_AGENTS`            | No client resolved, for example `--agents all` with none installed.                                       |                                                                                                            |
| `SETUP_ARTIFACT_MISSING`     | The server entry point or bundled skill does not exist.                                                   |                                                                                                            |
| `SETUP_ARTIFACT_INVALID`     | The server entry point or bundled skill is not a regular file.                                            |                                                                                                            |
| `SETUP_ASSET_INVALID`        | Skill preflight failed for a reason other than a conflict.                                                | `asset`, `correlation_id`                                                                                  |
| `AGENT_SKILL_CONFLICT`       | The installed skill differs from every shipped version. Pass `--force-skill` or `--no-skill`.             | `path`                                                                                                     |
| `AGENT_GUIDANCE_CONFLICT`    | Guidance preflight failed, for example malformed or unknown managed markers.                              | `asset`, `correlation_id`                                                                                  |
| `AGENT_MCP_CONFLICT`         | An existing `ast` registration is not this package's, or changed during repair.                           | `agent`                                                                                                    |
| `AGENT_TRUST_REQUIRED`       | Gemini CLI requires the working folder to be trusted.                                                     | `agent`, `correlation_id`                                                                                  |
| `AGENT_COMMAND_FAILED`       | A client command exited with a non-zero code.                                                             | `agent`, `operation`, `reason`                                                                             |
| `AGENT_COMMAND_TIMEOUT`      | A client command timed out.                                                                               |                                                                                                            |
| `AGENT_COMMAND_OUTPUT_LIMIT` | A client command exceeded the output byte limit.                                                          |                                                                                                            |
| `AGENT_COMMAND_START`        | A client command could not be started.                                                                    |                                                                                                            |
| `AGENT_ASSET_APPLY_FAILED`   | Writing or re-verifying a skill or guidance file failed.                                                  | When a write failed: `completed_writes`, `possibly_committed`, `rolled_back`, `rollback_failed`, `pending` |
| `AGENT_VERIFICATION_FAILED`  | A registration was saved but verification did not find the expected entry.                                |                                                                                                            |
| `SETUP_ERROR`                | Any other failure, including a client named in `--agents` that is missing from `PATH` or incompatible.    |                                                                                                            |

Each `completed_writes`, `possibly_committed`, `rolled_back`, `rollback_failed`, and `pending`
entry has the `physical_writes` shape. A write in `possibly_committed` or `rollback_failed` may be
on disk; inspect it before running setup again.

When a failure happens after the files were written, while a client's MCP entry is being
configured, the code is kept and `details` becomes
`{ cause, completed, skills, guidance, completed_writes }`: `cause` holds the original `details`,
`completed` the per-agent items finished so far, and `completed_writes` the files written.

`AGENT_NOT_INSTALLED`, `AGENT_INCOMPATIBLE`, and `SETUP_SCOPE_UNSUPPORTED` exist in the setup
service, but the CLI rejects those cases earlier with `SETUP_ERROR` or `USAGE`.

## `ast-tool uninstall`

### Result

| Field                 | Type                                           | Notes                                                                                                                         |
| --------------------- | ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `version`             | `2`                                            |                                                                                                                               |
| `status`              | `"ok"`                                         |                                                                                                                               |
| `command`             | `"uninstall"`                                  |                                                                                                                               |
| `server`              | as for setup                                   |                                                                                                                               |
| `agents[].agent`      | agent id                                       |                                                                                                                               |
| `agents[].executable` | string                                         |                                                                                                                               |
| `agents[].version`    | string                                         | Optional.                                                                                                                     |
| `agents[].mcp`        | `removed`, `absent`, `preserved`               |                                                                                                                               |
| `agents[].skill`      | `removed`, `absent`, `preserved`               | Absent with `--no-skill`.                                                                                                     |
| `agents[].guidance`   | `removed`, `absent`, `preserved`, `skill_only` | Absent with `--no-guidance`, and for `skill_only` clients with `--no-skill`.                                                  |
| `scope`               | `local`, `project`                             | As for setup.                                                                                                                 |
| `correlation_id`      | string                                         |                                                                                                                               |
| `physical_writes[]`   | `{ path, asset, status }`                      | `asset` is `skill`, `guidance`, or `mcp_config`; `status` is `removed` (file deleted) or `updated` (other content kept).      |
| `preserved[]`         | `{ asset, agent?, path?, reason }`             | What was left in place. `asset` is `skill`, `guidance`, or `mcp`; `agent` is set for MCP entries. `reason` is human-readable. |

The `--dry-run` result has `dry_run: true`, the same `server` and `scope`, and:

- `files[]`: `{ path, asset, status, reason? }`, where `status` is `removed`, `updated`, or
  `preserved` (with `reason`).
- `agents[]`: as for setup, but `branches` keys are `missing`, `current`, `repairable`,
  `conflict`, `shadowed` (Claude Code), and `blocked_untrusted_folder` (Gemini CLI). A branch is
  `{ writes?, commands }`, `{ preserve: true }`, or `{ stop: <error code> }`.

### Error codes

All exit `1` except `USAGE` (exit `2`).

| Code                                                                                                 | Meaning                                                                           | `details`                     |
| ---------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ----------------------------- |
| `USAGE`                                                                                              | Invalid options; uninstall also requires `--agents` and `--yes`.                  |                               |
| `SETUP_NO_AGENTS`, `SETUP_ARTIFACT_MISSING`, `SETUP_ARTIFACT_INVALID`                                | As for setup.                                                                     |                               |
| `SETUP_ASSET_INVALID`                                                                                | Skill removal preflight failed.                                                   | `asset`, `correlation_id`     |
| `AGENT_GUIDANCE_CONFLICT`                                                                            | Guidance removal preflight failed.                                                | `asset`, `correlation_id`     |
| `AGENT_MCP_CONFLICT`                                                                                 | The OpenCode configuration could not be read for removal.                         | `agent`, `correlation_id`     |
| `AGENT_TRUST_REQUIRED`                                                                               | Gemini CLI requires the working folder to be trusted.                             | `agent`, `correlation_id`     |
| `AGENT_COMMAND_FAILED`, `AGENT_COMMAND_TIMEOUT`, `AGENT_COMMAND_OUTPUT_LIMIT`, `AGENT_COMMAND_START` | As for setup.                                                                     |                               |
| `AGENT_ASSET_APPLY_FAILED`                                                                           | Removing a skill or guidance file failed.                                         | `completed_writes`, `pending` |
| `AGENT_VERIFICATION_FAILED`                                                                          | An entry was removed but verification still finds it.                             |                               |
| `UNINSTALL_ERROR`                                                                                    | Any other failure, including a listed client missing from `PATH` or incompatible. |                               |

A failure while a client's MCP entry is being removed keeps its code, and `details` becomes
`{ cause, completed, completed_writes, preserved }`.

## `ast-tool doctor`

The result is printed on stdout for every status, and the exit code follows `status`.

```json
{
  "schema_version": 1,
  "status": "degraded",
  "checks": [
    {
      "code": "watcher",
      "status": "degraded",
      "summary": "...",
      "reason_code": "...",
      "continuation": "..."
    }
  ]
}
```

| Field                   | Type                                       | Notes                                                                                       |
| ----------------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------- |
| `schema_version`        | `1`                                        |                                                                                             |
| `status`                | `healthy`, `degraded`, `failed`            | `failed` if any check failed, else `degraded` if any check is degraded. Exit `0`, `1`, `2`. |
| `checks[].code`         | see below                                  |                                                                                             |
| `checks[].status`       | `healthy`, `degraded`, `failed`, `not_run` |                                                                                             |
| `checks[].summary`      | string                                     | Human-readable; not stable.                                                                 |
| `checks[].reason_code`  | string                                     | Machine-readable cause. Its values are not enumerated here.                                 |
| `checks[].continuation` | string                                     | Optional; the command or action to try next. Human-readable; not stable.                    |

`checks` lists these nine codes in this order: `runtime_policy`, `project_config`, `compiler`,
`watcher`, `derived_index`, `operation_queue`, `index_cache`, `package`, `client_setup`.

Doctor reports problems as checks. Its error codes are `USAGE` (exit `2`) and `INTERNAL_ERROR`
(exit `1`).

## `ast-tool guidance`

```json
{ "status": "ok", "command": "guidance", "version": "v1", "text": "..." }
```

| Field     | Type         | Notes                                                                                    |
| --------- | ------------ | ---------------------------------------------------------------------------------------- |
| `status`  | `"ok"`       |                                                                                          |
| `command` | `"guidance"` |                                                                                          |
| `version` | string       | The version in the managed markers setup writes.                                         |
| `text`    | string       | Exactly what setup writes between its managed markers: LF newlines, no trailing newline. |

| Code             | Exit | Meaning                                               |
| ---------------- | ---- | ----------------------------------------------------- |
| `USAGE`          | 2    | Any argument was given.                               |
| `GUIDANCE_ERROR` | 1    | The bundled guidance could not be read or is invalid. |
