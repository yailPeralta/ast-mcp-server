# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

Incompatible changes to a documented contract are listed under `### Breaking` in the release that makes them. See [Stability contracts](docs/contracts.md) for what is covered.

## [Unreleased]

## [0.22.1] — published to `latest` and `next`, registry verified (2026-12-05)

### Release status

- npm published immutable `0.22.1` bytes with integrity `sha512-FsSWFmm2v6lbAuOld4vTdQc4xHwEP/mvkDzvmoWQ4Zm4B1a1mT2J96tkJZaJlOGm3F+E+0xd8QQTE8LvQfoxyA==` (publish run `47473763858`). A first public-registry verification run (`47474171721`) stopped before any consumer gate because the GNU `mv` sources could not be downloaded; the next run passed (`47474521731`) with every consumer gate run; `latest` and `next` both resolve to `0.22.1` (promotion run `47474850423`); and npm `gitHead`, the annotated `v0.22.1` tag, and the GitHub Release target exact commit `14c6edb9fb53c70eeaa5c2db6832ff6108c7cdb7`.

### Fixed

- The registry consumer smoke used by the release `verify-next` step and by `yarn test:local-registry` no longer passes a stray `"ast_resolve_conflicts"` argument to the `ast_scaffold_class` preview/apply replay. The extra argument shifted every later one, so the replay stopped with `ast_scaffold_class requires an absolute project root for no-write verification` before the remaining consumer checks ran. Only the verifier changes; the package content is the same as `0.22.0` (#592).

## [0.22.0] — published to `next`, verification failed, not promoted (2026-12-04)

### Release status

- npm published these immutable bytes under `next` with provenance and the expected Git commit (`ee8b0a8206559beca5cb8a98b3aecbacbb0b833b`, integrity `sha512-nMsGxAkPetU3aHL1MUFEmr8MgkbvfJSG2xRiZkbxZMtkjhJHo81rmi0/1VIOT41u0QftHZCHPmAEhxB3Ir7Zcw==`, publish run `47453086378`). Public-registry verification (run `47453501848`) then failed in the registry consumer smoke at the `ast_scaffold_class` replay, because of a defect in the verifier and not in the published package (#592). `0.22.1` supersedes `0.22.0` on `next`; `0.22.0` was not promoted to `latest`, tagged in Git, or released on GitHub.

### Added

- `ast_get_conflicts`, a new optional read-only tool (also available in batch reads) that lists git conflict hunks by inspecting files and the fixed `.git` state names. It never spawns git or reads the index. Each hunk is labelled `current` then `incoming` with the repository operation, so a rebase is not read as ours/theirs, and results are paginated (20 hunks by default, with `remaining`). Coverage is always `markers_only`, so modify/delete, marker-less binary and other marker-less conflicts can be missed, and `zdiff3` hunks are reported as `diff3`. The pinned host required set is unchanged. The `tools/list` digest is re-baselined for the new tool (#572).
- `ast_resolve_conflicts`, a new optional prepare tool (also available as the final batch step) that turns one explicit choice per conflict hunk (`current`, `incoming`, `both_current_first`, `both_incoming_first` or `custom` with `text`) into a hash-bound `resolve_conflicts` plan, applied with `ast_apply_operation`. Coverage is complete across the workspace: every hunk of every resolvable conflicted file needs a resolution and no partial plan exists. The plan reports `resolution.files[].checks[]` with the gate and strength per file: `typescript_diagnostics` (`compiler`), `angular_template_check` (`advisory`, with `template_diagnostics`), `json_parse` (`syntax_only`) and `byte_confinement` (`structural`). Detection stays `markers_only`, so conflicts without markers are not part of a plan; tsconfig files, lockfiles, generated files and binaries stay inventory-only and are resolved manually. The tool never runs git or stages files. The new `resolve_conflicts` kind is accepted by the `ast_apply_operation` output, the shared prepared-operation kind enum and the three existing prepare contracts are unchanged, and the tool-inventory, registry-consumer, canary and Harness digests were re-baselined. See `docs/adr/0018-filesystem-only-conflict-resolution.md`.
- The `structural-code-editing` skill is `4.11.0`: it documents the get-then-resolve conflict workflow. The published `4.10.0` bytes (npm `0.20.0` to `0.21.1`) are recorded as a predecessor.
- `yarn benchmark:conflicts`, a development benchmark that compares one default `ast_get_conflicts` call with a whole-file read, in estimated tokens. The result depends on file size: on the small committed fixtures (11 to 13 lines) the tool payload is larger than the file, and on generated files of 200 to 5000 lines it is 57.9% to 97.9% smaller. The tables and their limits are in `docs/spikes/conflict-token-ab.md` (#574).

### Fixed

- A project `package.json` that is not valid JSON (for example one carrying conflict markers during a merge) no longer turns off Angular detection. Node reads the project manifest while resolving and failed every lookup with `ERR_INVALID_PACKAGE_CONFIG`, so `@angular/core` looked absent, no template had evidence, and `ast_get_conflicts` and `ast_resolve_conflicts` reported conflicted external templates as `resolvable: false` with `outside_template_evidence`. In that case only, the installed package is now located by walking the ancestor `node_modules` directories and the request is resolved from the package's own manifest, so its `exports` and `main` still apply. Nothing is written to the workspace, and resolution with a valid `package.json` is unchanged (#581).

## [0.21.1] — published to `latest` and `next`, registry verified (2026-12-02)

### Release status

- npm published immutable `0.21.1` bytes with integrity `sha512-FpErZ/q3Kc9YDSngvdQTpJZjGmHr55ESFIL/+jbkVqKRRTXEWwU4av7AnUquaqdq3AyDJZs6D1gQdtBwNflYXA==` (publish run `46932731507`). Public-registry verification passed (run `46932957002`) with every consumer gate run; `latest` and `next` both resolve to `0.21.1` (promotion run `46933379917`); and npm `gitHead`, the annotated `v0.21.1` tag, and the GitHub Release target exact commit `c447c9718d1ecffd5eecfccdbbec9ff7e7d1a616`.

### Fixed

- `ast-tool upgrade` and `upgrade --check` now prove a global npm install whose prefix contains a UUID-like path segment. npm 11 and later print those segments as `***` in `npm root --global` and `npm prefix --global`, with no option to turn it off, so the redacted path did not exist and the check failed with `UPGRADE_PROVENANCE_UNSUPPORTED`. A redacted path is now accepted only when it equals npm's redaction of the running package's own location, and the existing existence and canonical ownership checks still apply. When it does not match, the error says npm hid part of its global path and the continuation names `npm install --global ast-mcp-server@latest` instead of the generic one. Paths without redaction behave as before (#543).

## [0.21.0] — published to `latest` and `next`, registry verified (2026-12-01)

### Release status

- npm published immutable `0.21.0` bytes with integrity `sha512-e+m5+DsgbQ4PWDc3c4wDYJFGsJkniUGNA1FezLQG4qoSkAfHl6EnLmrhXqZu+o203h8tSdnka2/jo3GuZBDFcA==` (publish run `46725825233`). Public-registry verification passed (run `46726771080`) with every consumer gate run; `latest` and `next` both resolve to `0.21.0` (promotion run `46747096036`); and npm `gitHead`, the annotated `v0.21.0` tag, and the GitHub Release target exact commit `80dcc3e7b08e2178adf30ec3794c1d09fb9bbe67`.

### Added

- Node.js 26 is now a supported and tested runtime line, next to exact Node.js 22.13.0 and the Node.js 24 line. The CI `quality` matrix runs every gate on Node.js 26, and the release-candidate matrix gains a third `node26` lane that accepts any `v26.x` binary from the new required `AST_NODE_26_BIN` variable and publishes `node26.json`; the local-registry consumer smoke accepts `--expected-node 26` with bundled npm `11.20.0`. `engines.node` stays `>=22.13.0`, and the release toolchain stays on Node.js 24. Node.js 26 does not bundle Corepack, so Yarn for that runtime comes from a separately provisioned Corepack (`npm install -g corepack`).
- `ast-tool setup` accepts `--no-skill` and `--no-guidance` for consumers that manage their own skills or compose their own instructions file. `--no-skill` leaves the bundled skill out: setup does not inspect, write, or report it, and an existing customized skill no longer fails setup. `--no-guidance` leaves the managed guidance block out: setup does not read or write the instruction file, so malformed managed markers no longer fail setup. With both, setup only registers or repairs the MCP entry. A skipped asset has no `skill` or `guidance` field in the per-agent result and no `physical_writes` entry. `--no-skill` with `--force-skill` is a usage error. Without the new options, setup is unchanged (#517).
- `ast-tool setup` accepts `--scope user|local|project` and `--project-root <dir>`. With `local` or `project`, Claude Code registers the server with `claude mcp add --scope <scope>`, runs every Claude Code command from the project root, and the skill is installed under `<project-root>/.claude/skills/`. These scopes require `--agents claude --yes` and `--no-guidance`; `--project-root` defaults to the current directory and is a usage error with the user scope. The result gains an optional `scope` field for these scopes. Claude Code inspection now follows its scope precedence (local, project, user): an `ast` entry at a higher-precedence scope with this package's entry point is reported as unchanged instead of `AGENT_MCP_CONFLICT`, and one at a lower-precedence scope leaves the requested scope to be registered. Without `--scope`, setup is unchanged (#517).
- `ast-tool setup` accepts `--dry-run`. It runs no agent command, not even the `--version` probe, writes no file, and creates no temporary directory. It prints a result with `"dry_run": true`: the exact skill, guidance, and OpenCode configuration file plans, and per agent a conditional MCP plan built from the same command builders as the real run: the executable, version check, working directory, ordered inspection commands, and the commands for each inspection status (`missing`, `repairable` with its recovery, `current`, and `conflict`, which stops setup). The MCP part is conditional because inspection is itself an agent command; the real run executes the branch that matches what it finds. `--dry-run` requires an explicit `--agents` list and `--yes`; `--agents all` and interactive setup are usage errors, because both run every client to detect it. A listed client missing from `PATH` fails as it does without `--dry-run`. Without `--dry-run`, setup is unchanged (#517).
- `ast-tool guidance` prints the agent guidance text and its version as `{ "status": "ok", "command": "guidance", "version": "v1", "text": "..." }`. `text` is exactly what `ast-tool setup` writes between its managed markers, and `version` is the marker version. It reads the text through the same code path as setup, so a consumer that composes its own instructions file with `--no-guidance` can embed it without depending on the package layout. Any argument is a usage error (#519).
- `ast-tool uninstall --agents <list> --yes` removes what `ast-tool setup` installed, with setup's `--scope`, `--project-root`, `--no-skill`, `--no-guidance`, and strict `--dry-run`. It derives every destination and command from setup's planners and command builders. It unregisters an MCP entry only when inspection finds this package's entry at the requested scope, then verifies it is gone; it removes the skill only when its files are exactly a shipped version, and the managed guidance block only when it is exactly the block setup writes, keeping the rest of the file byte for byte and deleting a file left empty; OpenCode loses only its matching `mcp.ast`. Foreign or edited items are kept and listed in `preserved` with a reason. File removals use the managed-file pinned-directory primitives, with new `removeManagedFile` and `removeManagedDirectoryIfEmpty`. Claude Code inspection now records the higher-precedence scope of a shadowing entry so uninstall can preserve it; setup behavior is unchanged (#518).
- `docs/contracts.md` documents the stability contracts for programmatic consumers: the CLI output streams, exit codes, and error envelope; the result shapes and error codes of `ast-tool setup` (including `--dry-run`), `uninstall`, `doctor`, and `guidance`; and the MCP tool names, with the two non-breaking cases where `ast_apply_operation` is not listed (apply guard not `allow`, or a platform other than Linux). Patch releases never break a documented contract; removing or renaming a documented field, error code, exit code meaning, or tool name happens only in a minor release under a `### Breaking` changelog section; additions are not breaking. `CONTRIBUTING.md` states when that section is required (#520).

### Changed

- The server no longer lists `ast_apply_operation` in `tools/list` on platforms other than Linux, even with `AST_MCP_APPLY_GUARD=allow`. Authenticated publication needs procfs descriptor paths and GNU `mv --exchange`, so apply could never succeed there, and a client had no way to know that without calling it. Read and prepare tools stay listed. `ast-tool setup` accepts a guarded Hermes registration that does not list apply on such a host. Linux is unchanged (#527).

### Fixed

- `ast-tool setup --agents <list> --yes` now probes only the listed agent clients. It used to run `<client> --version` on all six supported clients found on `PATH`, and some of them create files in the home directory when they start. `--agents all` and the interactive prompt still probe every client, because both have to discover what is installed (#516).
- `ast-tool setup` no longer fails with `AGENT_MCP_CONFLICT` when it runs inside a directory that has its own Claude Code `ast` entry at local or project scope. Claude Code reports the entry of the directory it runs in and hides the user-scoped one, so setup read the wrong entry. Setup now runs Claude Code from an empty temporary directory and removes it afterwards. Other clients keep the working directory of the process (#517).
- On Windows, `ast_rename_symbol`, `ast_replace_symbol_body` and `ast_scaffold_class` no longer return `MUTATION_BLOCKED` for every project. The symbolic-link checks compared a ts-morph path with forward slashes against a `realpathSync` path with backslashes, so equal paths compared unequal. The non-canonical side is now resolved to the native form before the comparison, and ts-morph paths are resolved once where planned changes are collected. A path that really goes through a link or junction is still rejected (#525).
- `ast_apply_operation` now probes the authenticated-publication capability of every destination directory before it stages any file. On a host without the publication primitives, such as one without `/proc/self/fd`, apply used to stage the first file, fail with `INTERNAL_ERROR` on the descriptor read, and leave a `<file>.ast-mcp-<operation_id>-<uuid>.tmp` next to the target, because the descriptor-based cleanup failed the same way. It now returns `MUTATION_BLOCKED` before writing anything in the project. There is still no pathname-only cleanup fallback (#526).
- `yarn test:release-candidate` can now pass its `dsh-adapter` gate outside CI. The gate ran with a private, empty `HOME` and a `TMPDIR` nested under the parent of `--output-dir`, so it could not find the installed Playwright Chromium, and Chromium and `tsx` exceeded the 107-byte Unix socket path limit. The matrix now passes the already-installed browser cache to that gate only (`PLAYWRIGHT_BROWSERS_PATH` when set, otherwise `$HOME/.cache/ms-playwright`) and fails in preflight when it is not an absolute path to an existing directory; it never downloads a browser, and the gate's pinned revision, version, and checksum checks are unchanged. The gate also gets its own owner-only `TMPDIR` under `/tmp`, checked against the socket path budget and removed with the candidate worktree. Every other command keeps its previous environment (#514).
- `ast-tool upgrade` and `ast-tool doctor` no longer suggest `ast-tool upgrade --check` for an installation that is not a supported global npm or Volta install, such as a pinned version in a custom prefix, where that command fails with `UPGRADE_PROVENANCE_UNSUPPORTED`. The `UPGRADE_PROVENANCE_UNSUPPORTED` continuation, the `UPGRADE_CLEANUP_FAILED` continuation after a provenance failure, and the continuation of a degraded `doctor` package check now say the installation is managed outside ast-tool and is upgraded by whoever manages it. Supported npm and Volta installs are unchanged (#521).

## [0.20.4] — published to `latest` and `next`, registry verified (2026-11-18)

### Release status

- npm published immutable `0.20.4` bytes with integrity `sha512-gkz3nyQ+hnp/VowOaUw2mOwzNGrYOyZ0UU6yVP8EI2LtuLR/HFqg8mdUHnjXXxYIwRV3+gUYc5ILHt5AzUDmsA==` (publish run `44354345836`). Public-registry verification passed (run `44355310666`) with every consumer gate run, and its evidence records the one accepted consumer audit advisory (`picomatch` GHSA-fc5q-39xc-vjpf, expiring 2027-02-18); `latest` and `next` both resolve to `0.20.4` (promotion run `44355910135`); and npm `gitHead`, the annotated `v0.20.4` tag, and the GitHub Release target exact commit `601b172cda8c1e32d2b7c2e002755a65da24b242`.

### Fixed

- `ast-tool upgrade` no longer hides why the latest version could not be read. `UPGRADE_INSPECTION_FAILED` now carries `details.reason`: `registry_command_failed` when the bound `npm view` command fails, `registry_response_invalid` when its output is not JSON or not a single version string, and `version_invalid` when a version is not valid semver. Each reason has its own continuation instead of the reinstall advice, which was wrong for all three; provenance errors keep it. No host paths or npm output are exposed (#501).

### Security

- The public-registry consumer audit in the release `verify-next` step now accepts only the unpatched `picomatch` ReDoS advisory GHSA-fc5q-39xc-vjpf (npm advisory `1247710`), and only until 2027-02-18, so the remaining consumer checks (setup idempotency and the inner MCP runner gates) run again. Every finding in the `npm audit --omit=dev` report must trace back to that advisory on `picomatch`, either directly or through dependents such as `tinyglobby` and `@ts-morph/common`; any other advisory or vulnerable package, an unrecognized report shape, counts that do not match the findings, or a run after the expiry date still fails the audit. The accepted advisory is recorded as `accepted_audit_advisories` in `registry-consumer.json`, and promotion validation rejects any recorded entry that does not match the reviewed exception exactly. The exception has the same runtime exposure as #497 and is to be removed once a patched `picomatch` ships (#503).

## [0.20.3] — published to `next`, verification failed, not promoted (2026-11-18)

### Release status

- npm published these immutable bytes under `next` with provenance and the expected Git commit (`ae54350c3764bfb6733b2f0ba62e9e3381c37b40`, integrity `sha512-9nyA/QkEdQYue1jVwoBHwLreTcrwIKpLhBdj0wgrp/IiUDuWb7Pbr6muKknMdEna6HT5o+EBBfx/z0DeyU189w==`, publish run `44233583548`). Public-registry verification (run `44234594705`) then failed at the consumer `npm audit`, which flagged the unpatched `picomatch` ReDoS advisory GHSA-fc5q-39xc-vjpf, before the setup idempotency and consumer runner gates ran (#503). `0.20.4` supersedes `0.20.3` on `next`; `0.20.3` was not promoted to `latest`, tagged in Git, or released on GitHub.

### Fixed

- `ast-tool upgrade` no longer fails with `UPGRADE_INSPECTION_FAILED` on npm 12. npm 12 prints `npm view ast-mcp-server@latest version --json` as a single-element array instead of a JSON string, so the latest-version check always rejected it. A single-element array is now unwrapped before the strict string check; empty, multi-element and non-string output is still rejected (#495).

### Security

- `yarn audit` now ignores only the `picomatch` ReDoS advisory GHSA-fc5q-39xc-vjpf (npm advisory `1247710`, through `npmAuditIgnoreAdvisories` in `.yarnrc.yml`, which matches the numeric npm ID rather than the GHSA ID). `4.0.7`, the latest published `picomatch`, is still affected, so no patched release exists to resolve to. At runtime `picomatch` is reached only through `@ts-morph/common` → `tinyglobby`, which matches the `include` patterns of the analyzed project's tsconfig, and no MCP tool input becomes a glob; the other paths are development-only. Only the advisory is ignored, not the package, and a dependency-policy test pins that exact shape. The ignore is to be removed once a patched release ships (#497).

## [0.20.2] — published to `latest` and `next`, registry verified (2026-11-17)

### Release status

- npm published immutable `0.20.2` bytes with integrity `sha512-m28f3p9i7uw8G717zn8xd3YkQHNtC8gTUoMym0Ra1dXrhRaf9vd1oss/mWBylLzwqYikhcbnrPvt+YB5BPJAWw==` (publish run `44063599579`). Public-registry verification passed (run `44064102535`); `latest` and `next` both resolve to `0.20.2` (promotion run `44064724959`); and npm `gitHead`, the annotated `v0.20.2` tag, and the GitHub Release target exact commit `4d814b9b4c973655b79baffee5214874cd1d820f`.
- A first publish dispatch (run `44061613028`) stopped at the preflight, before any change to the registry, because the `ci.yml` run on the `main` push of the release commit had not finished.

### Fixed

- Template evidence now fails closed when `@angular/core` does not resolve from the tsconfig but the symbol is declared with `@angular/core` decorators: a component or pipe member, a `@Pipe` class, or a selector-public directive member reports `template_coverage` `unfinished` with reason `compiler_missing` instead of `not_applicable`, so `ast_find_references` and `ast_explore` no longer omit template evidence and `ast_rename_symbol` returns `INCOMPLETE_EVIDENCE` for those members instead of planning a TypeScript-only rename (a `@Pipe` class rename stays TypeScript-only, as before). Other symbols stay `not_applicable`.

## [0.20.1] — published to `latest` and `next`, registry verified (2026-11-16)

### Changed

- No functional change. This release exists so that publication, public-registry verification and promotion run on one commit. `@ts-morph/common@0.29.1` now depends on `minimatch ^11.0.1`, so a consumer install resolves a `minimatch` version that GHSA-g3hv-75wg-m249 does not affect, and the cause that blocked promotion since `0.14.3` is gone. `0.20.0` could not be verified again because the `Release` workflow requires the release commit to be the head of `main` (#361).

### Release status

- npm published immutable `0.20.1` bytes with integrity `sha512-ZryoVAuggBSbDdC69UP10Bwmok2xTJ5guGKUH98nlETNViRU3uAYrgRAajmifCmslbulx98jOCxXR34D7rlqTg==` (publish run `43970477556`). Public-registry verification passed (run `43971830721`); `latest` and `next` both resolve to `0.20.1` (promotion run `43977738216`); and npm `gitHead`, the annotated `v0.20.1` tag, and the GitHub Release target exact commit `5fbf76ed20ee932b2e1838472cc685c08ce0f8eb`. It is the first release promoted to `latest` since `0.14.2`.
- A first verification (run `43971046559`) failed because the registry tarball returned HTTP 404 for about eight minutes after the publish. Three promotion attempts (runs `43972887989`, `43974943612`, `43975174353`) failed at `npm dist-tag` or at the credential check because of the promotion token, before any change to the registry. The token must be a granular access token with read and write access to the package and bypass of two-factor authentication.

## [0.20.0] — published to `next`, verification failed, not promoted (2026-11-13)

### Added

- `ast_find_references` and `ast_rename_symbol` now resolve `@Directive` members declared with `@Input`, `@Output`, `input()`, `output()` or `model()`, or listed in literal `inputs` / `outputs` metadata, in the consumer templates of the Project, with the scope, selector and alias rules already used for component members. These members reported `unfinished` with reason `cross_component` and `templates: 0`, and their rename returned `INCOMPLETE_EVIDENCE`. They now list `[x]`, `x="lit"`, `[(x)]` and `(y)` bindings on elements matched by the directive selector and reach `completed`, where `templates` counts the consumer templates examined because a directive has no template of its own. Rename rewrites property-named bindings and leaves alias-keyed bindings alone, so renaming the `control` property of `@Input('appPasswordTooltip') control` plans the TypeScript edits and keeps `[appPasswordTooltip]="..."`. Three cases stay fail-closed and keep rename at `INCOMPLETE_EVIDENCE`: a structural use in an in-scope template (`*appX` or `<ng-template appX>`, whose bindings are not read) and a directive that any component or directive of the Project names in `hostDirectives`, or could name through `hostDirectives` that are not a literal list of classes, stay `unfinished` with `cross_component`; a directive extended by another component or directive is `unsupported` with `inherited_member`. Rename also returns `MUTATION_BLOCKED` when another component or directive matched on the same element publishes the binding name being rewritten, for component members too: the rewritten key would stop binding that sibling. Metadata-listed members still list usages and refuse rename. Tool descriptions and schemas are unchanged. The README and the `structural-code-editing` skill describe the new contract; the skill is `4.10.0`, and the `4.9.0` bytes published in npm `0.18.0`, `0.18.1` and `0.19.0` are recorded as a predecessor (#478).

### Release status

- npm published these immutable bytes under `next` with provenance and the expected Git commit (`be93ea161bdfd9a594b6ac26ef0cd1779a8910da`, integrity `sha512-VaJ4daYCWVU+HoMMtDy/Iig8D+OTyRXCCxfHu9x4HCROicMMPFp9urKzbP7vYMqqg9DY4mTkkcwi+3xK3wrkng==`, publish run `43478636731`). Public-registry verification (run `43479233323`) then failed for the same reason as `0.14.3`–`0.19.0`: the consumer install resolves `minimatch@10.2.6` through `ts-morph@28.0.0`, flagged by `npm audit` for GHSA-g3hv-75wg-m249 (#361). `0.20.0` supersedes `0.19.0` on `next` and was not promoted to `latest`, tagged in Git, or released on GitHub.

## [0.19.0] — published to `next`, verification failed, not promoted (2026-11-13)

### Fixed

- `ast_find_references` and the `ast_explore` references block no longer list locations that are not usages of the requested symbol. For a method or property that implements an interface member or overrides a base member, the compiler groups the symbol with that contract and with every other implementation of it, so the result also held the declarations and call sites of sibling implementations and every match in `node_modules` declaration files; for an Angular lifecycle hook it listed the calls on every other component. Three kinds of location are now left out of `references`, `reference_count`, `total` and `affected_files`: locations in external-library files, unless the requested declaration is itself in one; declarations of the same member in a class or interface that does not extend or implement the requested member's owner (the contract itself and sibling implementers); and property accesses whose receiver type names only classes or interfaces that are neither the owner, a subtype of it, nor one of its supertypes. Overrides and implementations in subtypes of the owner are still listed, and so are calls through the contract or a base type, because they can reach the requested member. Subtyping is read from `extends` and `implements` clauses, not from type shape. A usage stays listed when its receiver type does not resolve to class or interface declarations, or when any member of a union or intersection is related or unresolved. The result reports what it left out in the new optional field `omitted_references: { external_library, unrelated_declarations, unrelated_usages }`, which is absent when every count is zero, so results without omissions are unchanged. The rename path is unchanged. The `ast_explore` output schema gained the field, so the tool-inventory, registry-consumer and canary digests were re-baselined (#470).
- Updated the pinned resolutions of `hono` to the patched `4.13.16` (GHSA-4m76-xfj5-7975, GHSA-h7mg-cq63-vhpq, GHSA-3gg2-335m-rxc6, GHSA-46wx-v44x-9hh2, GHSA-4h7h-rv7c-7m2v) and of `@hono/node-server` to the patched `2.1.6` (GHSA-qv5m-9pm6-hqp3, GHSA-jpvv-r467-5p4w). Both reach the server only through `@modelcontextprotocol/sdk`, and they moved from `4.13.13` and `2.1.5`. `yarn audit` reports no suggestions again (#472).

### Release status

- npm published these immutable bytes under `next` with provenance and the expected Git commit (`ef48af309822a28611bbe408a2c7f5aeb2819699`, integrity `sha512-UIoHx0zzFwXA3PmN7IadCWEl7NqH2wE8eYJY5LAm6z3VZB4zV0nAPyh1L1B6eFcbrLQQtMtlAqTpFyc9J7xggQ==`, publish run `43378972045`). Public-registry verification (run `43379395753`) then failed for the same reason as `0.14.3`–`0.18.1`: the consumer install resolves `minimatch@10.2.6` through `ts-morph@28.0.0`, flagged by `npm audit` for GHSA-g3hv-75wg-m249 (#361). `0.19.0` supersedes `0.18.1` on `next` and was not promoted to `latest`, tagged in Git, or released on GitHub.

## [0.18.1] — published to `next`, verification failed, not promoted (2026-11-12)

### Changed

- Angular template evidence scans up to 10 000 consumer components per symbol, up from 2000. Projects between those sizes now reach a `completed` template coverage verdict in `ast_explore` and `ast_find_references` where they ended with `work_exhausted`. The byte and node limits of the scan are unchanged. On the benchmark fixture the completed scan adds 671 ms at p50 on 2001 components and 1567 ms on 5001 for a 20-symbol `ast_explore` request; see `docs/spikes/0380-explore-template-latency.md` (#464).

### Release status

- npm published these immutable bytes under `next` with provenance and the expected Git commit (`82769b6d8bbacb2990a9f644ec0fbdf6e5e41bab`, integrity `sha512-O3YU3nVdD3pm81etI8vS7qFfv2HyZlvv2w3Zr/TBW9zuMw1szKp+XCeB4LseOTayQF53M+jv8NOJESayoGeTOw==`, publish run `43252848723`). Public-registry verification (run `43253468863`) then failed for the same reason as `0.14.3`–`0.18.0`: the consumer install resolves `minimatch@10.2.6` through `ts-morph@28.0.0`, flagged by `npm audit` for GHSA-g3hv-75wg-m249 (#361). `0.18.1` supersedes `0.18.0` on `next` and was not promoted to `latest`, tagged in Git, or released on GitHub.

## [0.18.0] — published to `next`, verification failed, not promoted (2026-11-10)

### Added

- `ast_explore` reports Angular template evidence in `evidence[].references` whenever it expands references: each item carries `origin` (`compiler`, `template_external`, `template_inline`) and the block adds `template_coverage` and `template_reference_count`, with the verdict `ast_find_references` gives for the same symbol. The fields are additive and absent when coverage is `not_applicable`, so output for non-Angular projects is unchanged (#380).
- New `ast_explore` omission reason `template_coverage_incomplete` (category `incomplete`, component `references`). Any coverage status other than `completed` raises it once per symbol and sets `evidence_complete: false`; the reason code is in `template_coverage`, and the omission is still counted when `max_bytes` drops the references block. A failure of the template step alone keeps the TypeScript references and reports `unfinished` with `template_unresolved` (#380).
- `yarn benchmark:explore-templates` measures the added latency on demand. The recorded run adds 1059 ms at p95 for `detail: "full"`, `limit: 20` on 501 components (threshold 2 s), and every request on 2001 components returns a typed result with `work_exhausted`; see `docs/spikes/0380-explore-template-latency.md` (#380).

### Changed

- In `ast_explore`, `reference_limit` now bounds the merged list of TypeScript and template items, with the same ordering as `ast_find_references`. Its input description still says "compiler references", and `reference_count` counts TypeScript items only. Page the remaining items through `ast_find_references` (#380).
- The `tools/list` digest changed because the `ast_explore` output schema gained the optional fields and the new omission reason. Tool descriptions and input schemas are unchanged. `ast_get_impact`, `ast_find_test_candidates` and the `ast_explore` call spines stay compiler-only (#380).
- The `structural-code-editing` skill is `4.9.0`: it and the README describe the `ast_explore` template evidence instead of the former TypeScript-only limit. The published npm `0.17.0` bytes (skill `4.8.0`) are recorded as a predecessor (#380).
- `ast_explore` reads and parses each Angular template at most once per request: the selected symbols share the component list, the template reads and the parses through a cache that lives for that request only. Items, order, per-symbol scan budgets and `template_coverage` verdicts are the same as before, and `ast_find_references` is unaffected. In the recorded run the added p50 for `detail: "full"`, `limit: 20` falls from 1040 ms to 179 ms on 501 components and from 4238 ms to 698 ms on 2001 components, where every symbol still ends with `work_exhausted`; see `docs/spikes/0380-explore-template-latency.md` (#454).

### Release status

- npm published these immutable bytes under `next` with provenance and the expected Git commit (`9154dc7bd17f326e04c7b7e4dbfb9fcde9a66cdf`, integrity `sha512-uqp5zaRnSCcW5JLHA/nAGaYgPUGwLcGnC17SpaE2npJPEowmL4yelqB1feyjSiDgbvVDAWybwYB8pDyJkUGW8Q==`, publish run `42901940061`). Public-registry verification (run `42902516235`) then failed for the same reason as `0.14.3`–`0.17.0`: the consumer install resolves `minimatch@10.2.6` through `ts-morph@28.0.0`, flagged by `npm audit` for GHSA-g3hv-75wg-m249 (#361). `0.18.0` supersedes `0.17.0` on `next` and was not promoted to `latest`, tagged in Git, or released on GitHub.

## [0.17.0] — published to `next`, verification failed, not promoted (2026-11-10)

### Added

- `ast_rename_symbol` runs an Angular template type check for renames that edit templates and reports the result as `template_diagnostics` (`status`, `reason`, `added`, `removed`, `added_errors`). The check is on by default and best-effort: it runs ngtsc in a one-shot child process that never writes to the workspace, within a time budget, and `unavailable` or `unfinished` statuses mean unknown, so run the project's build or tests. The field is absent for non-Angular projects and renames that edit no template; the `diagnostics` field stays TypeScript-only (#421).
- New `ast_rename_symbol` input `block_on_template_errors` (default `false`). It blocks the plan only when a `completed` check adds template errors, and `allow_new_errors` waives it (#421).
- The check needs `@angular/compiler-cli` to resolve from the project (same version as `@angular/compiler`, TypeScript within its peer range); it is not a declared peer, and without it the status is `unavailable` with `compiler_cli_missing`. `template_diagnostics[].file` is relative to the directory of the tsconfig, while `diagnostics[].file` is relative to `project_root` (#421).
- Spike results and the design decision are in `docs/spikes/0421-template-type-check.md` and `docs/adr/0017-template-type-check-worker.md` (#421).

### Changed

- Plans from a template-editing rename persist as plan schema v3 (the hash adds `template_diagnostics` and `block_on_template_errors`), even when the status is `unavailable` or `unfinished`. Plans without a check keep schema v2 and the same hash. After a downgrade or revert, schema v3 plans are rejected on import (#421).
- The `ast_rename_symbol` and `ast_find_references` tool descriptions no longer say template errors are not diagnosed; `ast_find_references` still reports usages only and points to `template_diagnostics` (#421).

### Fixed

- With `@angular/compiler` 18 or 19, template usage scans walked every subtree twice per nesting level, so `ast_find_references` on a `@Pipe` class or a component member reported `unfinished` with `work_exhausted` on deeply nested templates, and `ast_rename_symbol` refused the rename. Each template is now walked once on every supported major (#441).
- Upgrading the `structural-code-editing` skill over an unmodified install from npm `0.16.0` would have failed with a conflict: its content changed after `0.16.0` (#443) while the skill version stayed `4.7.0`, and the `0.16.0` byte set had no recorded predecessor. The published `0.16.0` bytes are now recorded, and the skill version is `4.8.0` (#447).

### Release status

- npm published these immutable bytes under `next` with provenance and the expected Git commit (`e49987bd1fd36432aa76ecb27ca8359eedb613ad`, integrity `sha512-NmjdENfdfLCSqdMJyazxHfx1XuFHgQeJlAB2XIpHGklqCKkwVw43xKMlXmDfdT7m1XT/b4mokx1MefFdj/AIyw==`, publish run `42753818346`). Public-registry verification (run `42754346795`) then failed for the same reason as `0.14.3`–`0.16.0`: the consumer install resolves `minimatch@10.2.6` through `ts-morph@28.0.0`, flagged by `npm audit` for GHSA-g3hv-75wg-m249 (#361). `0.17.0` supersedes `0.16.0` on `next` and was not promoted to `latest`, tagged in Git, or released on GitHub.

## [0.16.0] — published to `next`, verification failed, not promoted (2026-11-07)

### Added

- `ast_find_references` lists the binding usages of a selector-public member (`@Input`, `@Output`, `input()`, `output()` without aliases) in the templates of consuming components whose literal `imports` include the declaring standalone component, and reports `completed` only when every component template in the Project was read and every match resolved; otherwise `unfinished` with `cross_component`, `work_exhausted` or the template's own reason. (#408).
- Consumer template usages are also resolved through NgModules: a consumer declared in exactly one module with literal `declarations` sees that module's declarations plus the `exports` of its `imports`, followed through re-exported modules, and a standalone consumer importing a module sees its `exports`. When the `standalone` flag is absent, `@angular/core` 18 treats the consumer as module-declared and 19 or later as standalone. Spreads, variables, project calls such as `forRoot()`, a consumer declared in several modules or in none, and chains deeper than 32 modules stay `unfinished` with `cross_component` (#408).
- Consumer template usages follow literal aliases (`@Input('a')`, `@Input({ alias: 'a' })`, `input(x, { alias: 'a' })`, `output({ alias: 'a' })`), `model()` and `model.required()` (a two-way `[(x)]`, `[x]` and `(xChange)`, or the alias and `aliasChange`), and members listed in literal `inputs` / `outputs` metadata (`'x'`, `'x: alias'`, `{ name, alias }`). A non-literal alias or metadata entry stays `unfinished` with `cross_component` (#408).
- `ast_find_references` lists `| name` usages (kind `TemplatePipeName`) of a `@Pipe` class with a literal `name` and of its `transform` member, in the templates of components whose resolved scope (standalone or NgModule) contains the pipe class. A pipe with the same name outside that scope is ignored; a non-literal `name`, an opaque consumer scope that could see the pipe, or an unreadable template stays `unfinished`. `ast_rename_symbol` now renames a `@Pipe` class with TypeScript edits only (the `name` literal and every `| name` usage stay), while renaming `transform` stays refused with `INCOMPLETE_EVIDENCE` (#408).
- `ast_rename_symbol` now renames a selector-public member (`@Input`, `@Output`, `input()`, `output()`, `model()`) together with its consumer bindings when coverage is `completed`: each external consumer template gets a per-usage rewrite that keeps `[` `(` `[(` `bind-` `on-` `bindon-` and the values, a `model()` event key becomes `<name>Change`, and alias-keyed bindings stay. Consumer `.html` files are listed in `affected_files`, bound by hash and rolled back like the member's own template. It returns `MUTATION_BLOCKED` before any write for an inline consumer template, `[(x)]` on a non-`model()` pair, a new name that duplicates another input, output or alias of the directive (or its derived `Change` name) or is bound by another directive matched on the same element, `$any`, or a name in the directive's own selector. Opaque scopes, `hostDirectives`, `@Directive` members, non-literal aliases, members listed in `inputs` / `outputs` metadata and pipe `transform` stay `INCOMPLETE_EVIDENCE`. Diagnostics remain TypeScript-only, so run the project's build or tests afterwards (#408).

### Changed

- The `ast_find_references` and `ast_rename_symbol` descriptions now state the cross-component contract: `ast_find_references` template usages include consumer templates and `completed` covers templates inside the Project only, and `ast_rename_symbol` also rewrites consumer templates when coverage is `completed`. Input and output schemas are unchanged. Both descriptions are re-declared in `test/fixtures/declared-tool-contracts.json`, and the tool-inventory, registry-consumer and canary digests were re-baselined. The structural-code-editing skill, its operations reference and the README document consumer usages, the constructs that stay `unfinished` or are never examined (`setInput`, router input binding, `createComponent`, `hostDirectives`, `@Directive` inputs and outputs, consumers outside the Project), the `@Pipe` class and `transform` rename rules, and that diagnostics stay TypeScript-only, with template type checking of rename plans tracked in #421 (#408).

### Fixed

- Selector-public component members (`@Input`, `@Output`, `input()`, `output()`, `model()`) and `@Pipe` classes reported `template_coverage: completed` (pipes reported nothing), and a rename of an `@Input` was planned without blocking although the consuming templates were never read. They now report `unfinished` with the new reason `cross_component` (own-template usages are still listed for inputs and outputs), and `ast_rename_symbol` refuses them with `INCOMPLETE_EVIDENCE` (#407).
- `@Directive` members declared with `@Input`, `@Output`, `input()`, `output()` or `model()` reported no `template_coverage`, and members listed in the `inputs` / `outputs` metadata arrays of a `@Component` or `@Directive` were treated as plain members, so `ast_rename_symbol` planned their rename without blocking. They now report `unfinished` with reason `cross_component` (directives with `templates: 0`; a non-literal metadata array marks every member of the class), and `ast_rename_symbol` refuses them with `INCOMPLETE_EVIDENCE` (#410).
- Upgrading the `structural-code-editing` skill over an unmodified install from npm `0.11.0`–`0.15.1` failed with a conflict: `0.13.0`–`0.15.1` had no recorded predecessor, and the `0.11.0`–`0.12.0` predecessors did not list `references/operations.md`. Every published byte set is now recorded, and the skill version is `4.7.0` (#425).

### Release status

- npm published these immutable bytes under `next` with provenance and the expected Git commit (`0f5a3f137703fdd673640d00a04087db3b2808af`, integrity `sha512-eyKYMudp0DisVhVJctgwXwZERA2GGsNPP8eU+P/Zh7A9aSf/0mGG9PoGY6qxtBAMW+1FJd+nFLizqo8Go7NLZA==`, publish run `42329276499`). Public-registry verification (run `42331039791`) then failed for the same reason as `0.14.3`–`0.15.1`: the consumer install resolves `minimatch@10.2.6` through `ts-morph@28.0.0`, flagged by `npm audit` for GHSA-g3hv-75wg-m249 (#361). `0.16.0` supersedes `0.15.1` on `next` and was not promoted to `latest`, tagged in Git, or released on GitHub.

## [0.15.1] — published to `next`, verification failed, not promoted (2026-11-05)

### Changed

- `@angular/compiler` 18 and 19 are now supported (`>=18.0.0 <23.0.0`); an Angular 18 project previously reported `compiler_unsupported` and missed every template usage (#399).

### Fixed

- `publish-next` waits up to five minutes (was two) for the registry to expose an accepted publish before giving up, and when that bound is exhausted after a publish that did not throw, it now points the maintainer at `verify-next` instead of asking for a new dispatch that would try to republish immutable bytes. `0.15.0` was reported as failed 46 seconds before the registry served it (#395).

### Release status

- npm published these immutable bytes under `next` with provenance and the expected Git commit (`20548017b7c9266160963a0272ce8757b8f42a77`, integrity `sha512-+DkpmFAHMnvfKmZhEN8Rrk1baryumHcAkXgcw5YABhC6vzaAmD1WiPLP25YzoFNzSPFgz+L11yW/Nd4Ukq2Ixw==`, publish run `41970126401`, the first `publish-next` to confirm the registry readback under the widened bound). Public-registry verification (run `41970518670`) then failed for the same reason as `0.14.3` and `0.15.0`: the consumer install resolves `minimatch@10.2.6` through `ts-morph@28.0.0`, flagged by `npm audit` for GHSA-g3hv-75wg-m249 (#361). `0.15.1` supersedes `0.15.0` on `next` and was never promoted to `latest`, tagged in Git, or released on GitHub.

## [0.15.0] — published to `next`, verification failed, not promoted (2026-11-04)

### Added

- Angular template references (#370). In projects where `@angular/core` resolves, `ast_find_references` reports usages of a component member in its external (`templateUrl`) and inline templates. Items carry `origin` (`compiler`, `template_external`, `template_inline`), and the response adds `template_coverage` and `template_reference_count`; `reference_count` stays TypeScript-only and `total` counts both. Only `template_coverage.status: "completed"` supports an absence claim.
- `ast_rename_symbol` rewrites external Angular templates in the same reviewed, hash-bound plan, with rollback covering the templates. It returns `INCOMPLETE_EVIDENCE` when coverage is `unfinished` or `unsupported`, and `MUTATION_BLOCKED` for inline-template usages, a new name that collides with a template local, or `$any`. Apply remains sequential, not globally atomic.
- `@angular/compiler` (`>=20.0.0 <23.0.0`) is an optional peer dependency resolved from the target project; it is never bundled. `yarn test:package` now asserts it is absent from the packed `dependencies` and from a consumer install. Yarn PnP projects without `node_modules` report `unfinished` coverage.
- Workspace snapshots and the file watcher include Angular template files when Angular is detected; workspaces without `@angular/core` hash identically to before.

### Changed

- Documented limits: `ast_explore` references stay TypeScript-only (template evidence is tracked as a follow-up issue) and diagnostics, including the post-apply delta, stay TypeScript-only, so template-only errors are not detected.
- The `ast_find_references` and `ast_rename_symbol` descriptions now state the Angular template behavior: `ast_find_references` reports template usages tagged by origin with a `template_coverage` verdict and does not diagnose template errors, and `ast_rename_symbol` also rewrites external templates hash-bound to the workspace snapshot while diagnostics stay TypeScript-only. Input and output schemas are unchanged. The dsh-adapter smoke now declares both descriptions in `test/fixtures/declared-tool-contracts.json` (every other tool must still equal the public 0.13.0 contract), and the tool-inventory, registry-consumer and canary digests were re-baselined (#383).

- The issue #103 `node:test` suites now run once per CI run in a dedicated `fixture` job on pinned Node 24.16.0, in parallel with `quality`, instead of once per `quality` matrix entry; the workflow policy check pins both job chains (#368).
- The CI `quality` job now runs every committed `node:test` suite from the issue #103 chain: `npm-pack-json`, `acquisition`, `setup`, `test-lock`, `prepared-runner` and `prepared-install-build` join the exact-Node fixture command after the four suites it already ran, and the workflow policy check pins the extended command (#364).

### Fixed

- A `project_root` directory whose `tsconfig.json` is solution-style (`"files": []` or no `files`/`include`, plus a non-empty `references` array, as Angular CLI and other `tsc -b` layouts ship) no longer loads as a silent empty project with `source_count: 0`. Resolution now fails closed with a `PROJECT_NOT_FOUND` error that names the referenced configs and asks for one of them as `project_root`; passing a referenced `tsconfig.*.json` file directly is unchanged, and references are never followed automatically (#389).
- `ast_find_references` and `ast_rename_symbol` no longer count the declaration identifier as a reference. When a member was used before its declaration in source order, ts-morph returned the declaration identifier among the references, so the declaration appeared twice and `reference_count` was inflated by one. The declaration is now reported once and `reference_count` counts only real references (#390).
- The dsh-adapter smoke no longer reports a surviving Harness process tree when descendants are still exiting after a clean shutdown on a loaded runner. The lifecycle assertion now polls the owned process tree with a bounded ten-second deadline, and when survivors remain it keeps failing but lists each PID with its command line and parent chain (#363).

### Release status

- npm published these immutable bytes under `next` with provenance and the expected Git commit (`5b2d483001d21ef29a760a9c0ae538dc719f11ea`, integrity `sha512-4dUo7lyTyIGMPhWfVHHZ0BnUMXNAiSIapItorm3VTGiJXm8JyL6jW5lrNlj1LGyONAGtA6S6cHoFtiZxakGy1A==`, publish run `41905976154`). Public-registry verification (run `41906680048`) then failed for the same reason as `0.14.3`: the consumer install resolves `minimatch@10.2.6` through `ts-morph@28.0.0`, flagged by `npm audit` for GHSA-g3hv-75wg-m249 (#361). `0.15.0` was never promoted to `latest`, tagged in Git, or released on GitHub; the version that ships the ts-morph fix will supersede it.

## [0.14.3] — published to `next`, verification failed, not promoted (2026-11-01)

### Security

- Updated `@hono/node-server` to the patched `2.1.5` (GHSA-rmxm-3fg6-px4f, `serveStatic` decoded the request path a second time and could bypass middleware on static paths). It reaches the server only through `@modelcontextprotocol/sdk`, and the pinned resolution moved from `2.0.12`.
- Updated `minimatch` to the patched `11.0.3` (GHSA-g3hv-75wg-m249, potential denial of service through globparts amplification). The pin sits above the `^10.x` ranges still declared by `eslint`, `@eslint/config-array`, `@typescript-eslint/typescript-estree` and `@ts-morph/common`, a documented exception: those packages only call `minimatch()` and `Minimatch#match()`, none of the API removed in `11`, and the dependency-policy test records the exception so it can be dropped once the parents admit `11`.

### Fixed

- `ast_get_impact` with `direction: "incoming"` no longer returns an empty, incomplete result on larger projects. The compiler resolver now finds incoming references through the language service instead of walking every AST node, so its work scales with the number of references rather than the project size, and the project-wide computed-call scan runs on its own budget so it can no longer starve the reference lookup (#353).

### Release status

- npm published these immutable bytes under `next` with provenance and the expected Git commit. Public-registry verification then failed because the consumer install resolves `ts-morph@28.0.0 → @ts-morph/common@0.29.0 → minimatch@10.2.6`, vulnerable to GHSA-g3hv-75wg-m249, and the root `minimatch` resolution does not reach consumers (#361, upstream dsherret/ts-morph#1697); `0.14.3` was never promoted to `latest`, tagged in Git, or released on GitHub.

## [0.14.2] — published to `latest` and `next`, registry verified (2026-10-28)

### Security

- Updated `qs` to the patched `6.16.1` (GHSA-6pq8-jhm2-2vcw, `qs.stringify` with `arrayFormat: 'comma'` could throw an uncaught `TypeError`). `qs` reaches the server through `express` and `body-parser`, and the pinned resolution moved from `6.16.0`.

### Changed

- Updated runtime dependencies: `ts-morph` from `24.0.0` to `28.0.0`, `@toon-format/toon` from `4.1.0` to `4.4.0`, and `@modelcontextprotocol/sdk` from `1.32.1` to `1.32.2` in the lockfile.
- Updated development tooling: Vitest 5 (now with an explicit `vite` development dependency), `@types/node` 26, `gpt-tokenizer` 4, and patch updates to ESLint, Prettier, `typescript-eslint` and `yaml`. `process.disconnect` is now called optionally in the compiler worker entry to match the stricter Node 26 typings.
- Updated reviewed GitHub Actions pins (`actions/setup-node` 7.1.0, `actions/upload-artifact` 7.0.2, `actions/download-artifact` 8.0.2, `github/codeql-action` 4.39.1), including the release workflow.

### Release status

- npm published immutable `0.14.2` bytes with integrity `sha512-fUKylMtamBEIBdLcGz27udjRLLl1+OTRir+0vRegN8x7JzM13uIZZ5lGFNEc7/rkUiFqmEE9HrrxvTRw2cgnYg==`. Public-registry verification passed; `latest` and `next` both resolve to `0.14.2`; and npm `gitHead`, the annotated `v0.14.2` tag, and the GitHub Release target exact commit `425a967002178dde685cae1dcf0ec5fad533ff54`.
- Publish run `40753973275` succeeded on its first attempt, with no ambiguous readback; verification `40755636111` and promotion `40756782907` are green and authoritative.

## [0.14.1] — published to `latest` and `next`, registry verified (2026-10-26)

### Security

- Deduplicated `zod` in the lockfile to the patched `4.6.7` (GHSA-mrhx-c7xc-m3w5). The `@modelcontextprotocol/sdk` range `^3.25 || ^4.0` had kept a second, vulnerable `4.4.3` copy beside the direct dependency; `yarn audit` did not report it. No runtime code or advertised tool contract changes.

### Release status

- npm published immutable `0.14.1` bytes with integrity `sha512-Z9a0rXsYYf+Eef8XCoA6qrId1puqiq3nFjsb5FP165OsvRr666MdL9N66/RmHXb/Uu7ynoVZ9X2ZqGSHED4H5A==`. Public-registry verification passed; `latest` and `next` both resolve to `0.14.1`; and npm `gitHead`, the annotated `v0.14.1` tag, and the GitHub Release target exact commit `f37f398b083135f0f65a265c8aca26d9edc5c74d`.
- Publish run `40377206195` reported its readback as ambiguous because of registry lag although npm accepted the version (it appeared about 40 seconds later); verification `40387042272` and promotion `40387852805` are green and authoritative.

## [0.14.0] — published to `latest` and `next`, registry verified (2026-10-25)

### Changed

- Migrated schema validation to Zod 4 (`^4.6.7`). The published `tools/list` contract changes shape and Zod's validation error messages differ: tool input schemas no longer all declare `additionalProperties: false` (16 of 16 before, 1 of 16 now), shared `$ref` definitions are inlined (27 before, 0 now), the serialized `tools/list` grows from 100,923 to 126,562 bytes, integer fields declare a maximum of 9007199254740991, and UUID fields gain a `pattern`. Clients that cache or diff the advertised schemas should refresh them.

### Security

- Upgraded `@modelcontextprotocol/sdk` to `^1.32.1` (GHSA-6qxp-vccf-f47h), `body-parser` to 2.4.0, and `zod` to 4.6.7 for the memory-exhaustion advisory, and raised the `hono` and `fast-uri` resolutions to 4.13.13 and 3.1.9. `yarn audit` reports no suggestions.

### Release status

- npm published immutable `0.14.0` bytes with integrity `sha512-+g1GpmB9ZMd4tB/z7o75AZ4LdnqEn+MQDiRh0LDBV2j4xb9iKB8XMoiME47tW0u2HgfxWsKtQBChGxfnrz3dVw==`. Public-registry verification passed; `latest` and `next` both resolve to `0.14.0`; and npm `gitHead`, the annotated `v0.14.0` tag, and the GitHub Release target exact commit `f6e64751398f69eb3f0f1abc808f4221f7d2bc52`.
- Publish run `40232707904` reported its readback as ambiguous because of registry lag although npm had accepted the version; verification `40249874010` and promotion `40255528749` are green and authoritative.

## [0.13.1] — published to `latest` and `next`, registry verified (2026-09-01)

### Fixed

- The DeepSeek Harness adapter now opts into a bounded canonical-JSON text projection when a successful MCP result has structured data but no ordinary text, preserving lossless `structuredContent` while making native Agent/Session results useful and durable. The mandatory pinned-host smoke freezes the public 0.13.0 RED baseline and verifies the released correction across the next model request, persisted `tool/result`, cold replay, guarded catalog, and cleanup readback.
- `ast_explore` now publishes its complete object input schema while retaining all cross-field runtime rejection, and `ast_get_impact` no longer advertises one false output shape across JSON and TOON. The pinned Harness gate binds the public empty-schema RED to released registry/native parity and unchanged hashes for the other 14 model schemas.
- Timeout ownership is now explicit across the Harness, queue, and AST worker: the shipped outer timeout exceeds the complete queue/execution/margin budget, deterministic slow work returns bounded AST-owned operational errors, queued work never starts after its deadline, cancellation remains correlated across worker generations, and cleanup proves zero active work, held requests, listeners, or owned processes.
- Harness lifecycle handling now converges deterministically through MCP removal and reconnect, rejects retired-generation effects, preserves AST `REQUEST_CANCELLED` authority separately from bridge transport observations, and completes correlated shutdown without residual state. The pinned native and rendered-GUI gates verify the `15→0→15` catalog sequence, request/header identity, secret-safe diagnostics, and ordered cleanup that still runs every owner check after an earlier cleanup failure.

### Release status

- npm published immutable `0.13.1` bytes with integrity `sha512-jqgGoYs8fe7J+E25lZusLK4wV6sjM5n5qiWnfe1RJIxOFo1r5nbtcBr1a/fdSWTYf/37bUNkshQp86UrdBHOsA==`. Public-registry verification passed; `latest` and `next` both resolve to `0.13.1`; and npm `gitHead`, the annotated `v0.13.1` tag, and the GitHub Release target exact commit `27b80a3da169b473a3b5c5dfea69ed52903ed4c7`.
- Main CI `33460585683`, Security `33460585625`, publish `33461292810`, verification `33461385440`, and promotion retry `33461651288` are green. Initial promotion run `33461571363` changed `latest` successfully but its bounded readback timed out; the verified idempotent retry is authoritative.

## [0.13.0] — published to `latest` and `next`, registry verified (2026-08-29)

### Added

- DeepSeek Harness Developer Preview adapter (roadmap initiative 4, first slice): `cordis.patch.yml` mounts the packaged `ast-mcp-server` stdio command through `@deepseek-ai/dsh-mcp-client`, declared via the exact `"dsh": {"bundle": {"patch": "./cordis.patch.yml"}}` contract with the pinned identity recorded separately in `deepseekHarness` (revision `cd5ef814…`, `dsh-v0.1.2-alpha.1`). The first surface is reads + prepare + preview with a fail-closed apply guard (`ast_apply_operation` registers only under an explicit `AST_MCP_APPLY_GUARD=allow`; unset, `deny`, or invalid denies it). `yarn test:dsh-adapter` is a mandatory, never-skipping gate: tarball fixture and hashes, guard matrix, and — against the clean source-built pinned Harness — native-mode profile composition plus Harness-mediated read, dry-run rename, preview, apply absence, and rejected direct apply invocation.

## [0.12.0] — published to `latest` and `next`, registry verified (2026-08-27)

### Added

- Diagnostic pagination can now include opt-in bounded aggregates computed from the complete normalized snapshot, with code and file dimensions capped at 20 entries and explicit coverage metadata.
- Added an immutable tool capability catalog with MCP, batch, and agent projections derived from one source of truth, plus independent inventory, integration, canary, package, and documentation oracles.

### Fixed

- Canary validation continues to enforce the established public runtime gate payload while capability metadata is checked independently, preventing an internal catalog change from widening the public canary schema.

### Release status

- npm published these immutable bytes under `next` with provenance and the expected Git commit. Public-registry consumer and release-preflight verification passed, `latest` and `next` both resolve to `0.12.0`, and the annotated `v0.12.0` tag plus GitHub Release resolve to the same release commit.

## [0.11.2] — published to `latest` and `next`, registry verified (2026-08-25)

### Added

- Added an explicit per-connection supervised compiler-worker mode that can recycle an idle compiler child while the local stdio parent remains connected; `in_process` remains the default and rollback, and TTL `0` disables recycling.
- Added scoped Linux evidence on exact Node.js 22.13.0 and Node.js 24 for PSS reclamation, stable compiler fingerprints, SQLite reuse, bounded redaction, and parent-death cleanup without orphans.

### Fixed

- Compiler-worker startup now waits for `ready` before replaying initialization, preventing cross-channel settlement ordering from rejecting the first forwarded request as stale.
- CLI project-discovery fixtures now create the external project directory before concurrent configuration writes, eliminating a nondeterministic `ENOENT` setup race.
- Public-registry verification now copies the isolated runner's complete local runtime dependency closure, including the shared managed-skill validator, before launching it outside the source tree.
- A deterministic copied-runner regression executes the isolated entry point and rejects any local import omitted by its production bootstrap.

### Release status

- npm published these immutable bytes under `next` with provenance and the expected Git commit. Public-registry consumer and release-preflight verification passed, `latest` and `next` both resolve to `0.11.2`, and the annotated `v0.11.2` tag plus GitHub Release resolve to the same release commit. This release supersedes immutable versions `0.11.0` and `0.11.1`, whose separate public-registry verification defects prevented promotion.

## [0.11.1] — published to `next`, verification failed, not promoted (2026-08-23)

### Fixed

- Public- and local-registry consumer verification now share one dependency-free managed-skill validator that derives the expected release version from the bundled skill metadata, compares installed copies byte-for-byte, and rejects embedded managed guidance.
- The exact-tree release matrix now runs `test:local-registry` under both supported Node.js lanes, preventing managed-asset verifier drift from reaching publication again.

### Release status

- npm published these immutable bytes under `next` with provenance and the expected Git commit. Public-registry verification then failed because the isolated registry runner omitted its newly imported managed-skill validator module; `0.11.1` was never promoted to `latest`, tagged in Git, or released on GitHub.

## [0.11.0] — published to `next`, verification failed, not promoted (2026-08-23)

### Added

- Managed setup and `install-skill` now install manifested multi-file skill bundles atomically, verify every bundled digest, and admit exact npm-proven predecessor bytes without treating version text as ownership.
- `ast-tool upgrade --check` inspects supported direct npm and Volta installations without mutation; `ast-tool upgrade` performs the safe direct update with isolated package-manager state and then reconciles managed assets.
- CLI batch and doctor project selection now discovers the nearest `tsconfig.json` or `jsconfig.json` up to the Git or filesystem boundary, while rejecting same-level ambiguity and symlinked config identities.
- `ast-tool doctor` reports bounded, privacy-safe compiler, session, index, and queue state with executable continuations; unavailable registered-session evidence is reported as `not_run` instead of being fabricated.

### Fixed

- Project watchers now ignore events owned by exact symbol-index cache artifacts while preserving legitimate source invalidations, including POSIX filenames containing a literal backslash.

### Release status

- npm published these immutable bytes under `next` with provenance and the expected Git commit. Public-registry verification then failed because two consumer validators still required skill bundle `4.4.0` while the package correctly contained `4.5.0`; `0.11.0` was never promoted to `latest`, tagged in Git, or released on GitHub.

## [0.10.0] — published to `latest` and `next`, registry verified (2026-08-22)

### Added

- Added deterministic atomic `ast_explore` clusters, categorized omission metadata, opt-in compiler-authoritative call spines, and registered-handler parity across MCP and the batch CLI.
- Added read-only `ast_find_test_candidates` across MCP and `ast-tool run`, with incoming compiler authority, fail-closed incomplete evidence, whole-candidate pagination, and lossless final JSON/TOON parity.

### Fixed

- Oversized `ast_explore` call-spine aggregates are omitted atomically instead of failing valid requests.
- SQLite capability fallback now preserves fresh compiler-backed reads while retaining failed memory-backed index observability. Stable capability and invalid-root fallbacks retry only after restart or policy change; transient storage failures continue to recover automatically.

### Release status

- npm published these immutable bytes under `next` with provenance and the expected Git commit. Public-registry consumer and release-preflight verification passed, `latest` and `next` both resolve to `0.10.0`, and the annotated `v0.10.0` tag plus GitHub Release resolve to the same release commit.

## [0.9.2] — local release candidate, pending release (2026-08-16)

### Fixed

- Public-registry verification now derives both the consumer report and the release-preflight exact-key validator from one canonical SQLite-default gate contract, preventing duplicated fixtures from masking producer/validator drift while preserving fail-closed rejection of missing or unexpected gates.

### Release status

- This local recovery candidate is pending exact-tree CI and the repository's separately authorized delivery sequence. It has not been published to npm, assigned to `next` or `latest`, tagged in Git, or released on GitHub; registry and GitHub readbacks remain authoritative.

## [0.9.1] — published to `next`, verification failed, not promoted (2026-08-16)

### Fixed

- Public-registry verification now creates and normalizes its harness-owned explicit canary cache root to owner-private `0700`, independent of the runner umask, before exercising the package's fail-closed SQLite storage boundary.

### Release status

- npm published these immutable bytes under `next` with provenance and the expected Git commit. The public registry consumer passed every package, provenance, SQLite, mutation, and setup gate, including the corrected owner-private canary root; final release preflight then rejected the report because its duplicated exact-key schema still described the earlier memory-default gate set. Version `0.9.1` was never promoted to `latest`, tagged in Git, or released on GitHub.

## [0.9.0] — published to `next`, verification failed, not promoted (2026-08-16)

### Added

- Added bounded `ast-tool cache inspect` and confirmation-gated `ast-tool cache clear --yes`; both avoid host paths, reject unsafe trees, preserve unknown files, and perform no automatic garbage collection.

### Changed

- Native SQLite is now the requested symbol-index backend when `AST_SYMBOL_INDEX_PERSISTENCE` is absent or `enabled`; explicit `disabled` remains the immediate memory-only rollback, and `canary` still requires an explicit safe root.
- The current development-line engine floor and lower evidence lane are Node.js `>=22.13.0` and exact `v22.13.0` respectively; Node.js 24 remains governed by major, and active harnesses no longer use `--experimental-sqlite`.
- Default persistence resolves through an explicit override, XDG cache home, then HOME, while invalid explicit overrides fail closed instead of being hidden by another root.
- Integration, package, CLI and consumer harnesses now exercise default SQLite, restart reuse, explicit rollback, mutation-only cache isolation and private artifacts.

### Fixed

- Promotion now tolerates bounded npm dist-tag propagation lag while revalidating package version, `gitHead`, integrity, provenance, and the complete `next`/`latest` state on every readback.

### Security

- Package-created cache directories use `0700`; SQLite main, WAL, SHM and quarantine artifacts use `0600` on supported Linux, with no-follow, ownership, link-count and device/inode validation around database open, quarantine and cleanup.

### Release status

- npm published these immutable bytes under `next` with provenance and the expected Git commit. Public-consumer verification stopped because its harness created the explicit canary cache root without guaranteeing owner-private permissions; the package correctly failed closed. Version `0.9.0` was never promoted to `latest`, tagged in Git, or released on GitHub.

## [0.8.1] — published to `latest` and `next`, registry verified (2026-08-14)

### Fixed

- Public-registry verification now prepares the pinned GNU coreutils 9.7 `mv` primitive before running the managed-setup consumer smoke, and workflow policy rejects removal or reordering of that prerequisite.

### Release status

- npm published these immutable bytes under `next` with provenance and the expected Git commit. Public-consumer verification passed, `latest` and `next` both resolve to `0.8.1`, and the annotated `v0.8.1` tag plus GitHub Release resolve to the same release commit.

## [0.8.0] — published to `next`, verification failed, not promoted (2026-08-14)

### Fixed

- OpenCode effective-config discovery and verification now run against disposable routed copies because the client normalizes both configured files even for diagnostic commands; the real planned destination remains snapshot-protected.

### Added

- Added managed `structural-code-editing` activation guidance for the verified Claude, OpenCode, Codex, and Gemini global instruction surfaces; Hermes and Copilot remain explicitly skill-only.
- Added an exact SHA-256 release manifest for safe upgrades from registry-proven skill bytes and packaged the canonical marker-free guidance payload.

### Changed

- Setup now preflights MCP, skill, and guidance across every selected client before mutation, preserves user-owned instruction bytes, applies snapshot-checked descriptor-bound file writes, and reports schema v2 with logical outcomes plus completed, possibly committed, rolled-back, rollback-failed, pending, and successful physical asset states.
- `install-skill` uses the same official-byte manifest but remains skill-only; explicit force never bypasses guidance ownership, route, or race checks.
- Managed file writes hold staged and preimage inodes through publication, use no-clobber descriptor links for creation and atomic exchange with exact-pair rollback for replacement, reject same-inode content or mode races before cleanup, then reauthenticate unchanged/completed postimages before later asset or MCP writes.

### Release status

- npm published these immutable bytes under `next` with provenance and the expected Git commit. Public-consumer verification stopped during managed setup because the verification workflow had not prepared its required GNU coreutils 9.7 `mv`; the package was never promoted to `latest`, tagged, or released on GitHub. Version `0.8.1` superseded it after verified publication.

## [0.7.2] — published to `latest`, registry verified (2026-08-13)

### Fixed

- Promotion preflight now validates raw npm registry metadata exactly once, compares live integrity with the verified artifact before and after mutation, and classifies the normalized readback without reinterpreting its field schema.
- Added a composed regression covering eligible, already-promoted, and integrity-drift promotion readbacks.

### Added

- Expanded convergent setup to Claude Code, Hermes, OpenCode, Codex CLI, Gemini CLI, and GitHub Copilot CLI with fail-closed versioned contracts.
- Added native checkbox selection, shared `.agents/skills` planning, routed JSONC-safe OpenCode configuration, bounded correlated diagnostics, and fixture admission gates.

### Release status

- npm promoted the immutable `0.7.2` bytes to `latest`. Later `next` assignments do not alter those bytes, and the `0.8.x` sections above describe distinct package versions that cannot be attributed to `0.7.2`.

## [0.7.1] — published to `next`, verified, not promoted (2026-08-12)

### Fixed

- Public-registry verification now creates physical fake Claude Code and Hermes executables, preserving each agent identity after executable canonicalization.
- Added a regression through the real agent detector so future consumer smokes cannot reintroduce identity-collapsing symlinks.

### Release status

- The package was published under the `next` dist-tag with valid npm provenance and passed its exact-SHA public-consumer verification. Promotion was rejected before mutation because the preflight passed a normalized registry record back into the raw-record validator. It was never promoted to `latest`, tagged, or released on GitHub; `0.7.2` supersedes it.

## [0.7.0] — published to `next`, not promoted (2026-08-12)

### Added

- Compiler-backed, freshness-aware impact traversal with bounded direct/transitive relationships and fail-closed test-candidate evidence.
- Opt-in SQLite symbol-index canary with corruption/write-failure fallback, restart reuse, explicit recovery, and bounded project-status observability; default and reserved `enabled` policies remain memory-only.
- Bounded per-project scheduling, cancellation/deadline semantics, idempotent graceful shutdown, and a closed public-error envelope with correlation IDs.
- Deterministic Linux x64 production-readiness evidence across Node.js 22.5.0 and Node.js 24 for this repository and `x-scraper`.
- Exact-SHA staged release workflows for `next` publication, public-registry verification, and separately authorized `latest` promotion.

### Changed

- Symbol search and impact discovery now remain compiler-authoritative while applying deterministic limits before globally materializing expensive relationships.
- The supported release target is explicitly Linux x64 with the required GNU coreutils publication primitive; other platforms and architectures remain unverified.
- The package now ships its support and security policies alongside the README, changelog, binaries, and bundled structural-editing skill.

### Security

- Release preparation, GitHub authorization, OIDC publication, and npm-token promotion use physically separated least-authority phases with lifecycle scripts disabled.
- Workflow actions, permissions, inputs, conditions, commands, environments, and credential placement are checked against a closed immutable policy.
- Package publication binds exact tarball bytes and packed `gitHead` to the authorized SHA; consumer verification independently proves preview/apply/replay postimages and no-write failure paths.
- Public MCP and stderr errors are bounded and sanitized against source, path, stack, environment, and credential disclosure.

### Release status

- The package was published under the `next` dist-tag with valid npm provenance, but its deterministic public-consumer verification failed because the verifier canonicalized both fake agent symlinks to one fixture identity. The package was never promoted to `latest`, tagged, or released on GitHub; `0.7.1` supersedes it.

## [0.6.0] - 2026-08-05

### Added

- Read-only `ast_get_file` with bounded exact source lines, SHA-256 byte hashes, compiler snapshot state, and `symbols_only` body-free output.
- `ast_get_file` now also returns bounded project freshness metadata, distinguishing fresh, pending, stale, rebuilding, and degraded session state from the file-level snapshot state.
- Project-scoped file snapshot validation with UTF-8 checks, traversal rejection, symlink containment checks, and ambiguous-path failures.
- Read-only `ast_explore` with query/file/symbol routing, progressive source and compiler-reference evidence, freshness/completeness metadata, unresolved selectors, and serialized byte budgets.
- Public trust guidance for compiler, syntax, heuristic and derived-index evidence, including the fail-closed rules for stale/degraded reads and compiler-backed test candidates.
- A deterministic context workflow benchmark comparing full-file, primitive, and composed exploration workflows.

## [0.5.1] - 2026-08-05

### Added

- Bounded JSON-safe project status contracts and the read-only `ast_get_project_status` tool.
- Session freshness metadata with separate source, config, and canonical fingerprints.
- Serialized operation-queue accounting and status integration without changing reviewed mutation semantics.

### Changed

- Source synchronization verifies stability across refresh, snapshot, refresh, and verification before reporting fresh state.
- Phase 1 keeps the symbol index disabled while exposing explicit stale/degraded recovery state.
- Documentation now distinguishes file snapshot freshness from project freshness, reports bounded read budgets/truncation, and defines the prepare-review-apply mutation boundary.

### Security

- Status projections redact identities, absolute paths, credentials, and multi-token `Authorization` values at both transition and projection boundaries.
- Noncanonical external fingerprints are converted to bounded opaque SHA-256 digests before projection.

## [0.5.0] - 2026-08-03

### Added

- Relevance-ranked symbol search with `selectors`, `summary`, and backward-compatible `full` detail profiles.
- Progressive semantic references with location-only defaults and opt-in bounded source context.
- `ast_scaffold_class`, a strict prepare-only class scaffold that generates explicit throwing method placeholders and uses the existing preview/apply protocol.
- Hash-bound absent-file plans with atomic no-clobber creation, conservative rollback, persisted replay, and idempotent receipt recovery.
- A checked result-shaping workflow benchmark covering ranking, selector chaining, multi-file references, JSON/TOON payloads, call counts, evidence preservation, and complete tool metadata.

### Changed

- Symbol search now defaults to ranked `summary` records with a 20-result page. Use `detail: "full", limit: 100` for the v0.4.0 result profile.
- Reference search now defaults to `locations` without source lines. Use `detail: "context"` for the v0.4.0 record profile.
- MCP and batch client identity now derives from the shipped package version instead of a separately maintained literal.

### Security

- Scaffold inputs are strict and bounded; identifiers, duplicates, raw TypeScript fragments, paths, parent directories, and target absence are validated before plan creation.
- File creation uses same-directory exclusive staging plus an atomic hard-link commit and never falls back to overwrite-capable rename.
- Existing rename/body-replacement plan hashes and persisted modification plans remain compatible.

## [0.4.0] - 2026-08-03

### Added

- Opt-in TOON envelopes for symbol search, semantic references, and diagnostics through `output_format: "toon"`.
- Plain TOON output for final read-only batch results through `ast-tool run --output-format toon`.
- Reproducible JSON/TOON benchmark with lossless round trips, UTF-8 bytes, `o200k_base` token estimates, encoding latency, static tool-metadata accounting, and negative controls.

### Changed

- Collection-heavy tools validate their canonical Zod outputs explicitly before returning JSON or TOON. They no longer advertise one MCP `outputSchema` because their structured result can be either the canonical object or a TOON envelope.
- The bundled structural-code-editing skill now selects TOON only for measured collection shapes and keeps JSON for source, outline, file-list, and mutation workflows.

### Security

- Batch steps reject statically declared and dynamically resolved TOON intermediates before the affected invocation.
- TOON output is capped at 10 MiB after UTF-8 encoding, and mutation preparation remains JSON-only so review coordinates are never compacted.
- Successful MCP TOON output is decode-checked against the validated value, and MCP error text is capped at 64 KiB of UTF-8.
- The transitive Hono runtime is resolved to `4.12.34`, closing GHSA-8j4g-w8fx-2239 from the MCP SDK dependency tree.

## [0.3.0] - 2026-08-03

Initial public release.

### Added

- Bounded structural reads for project files, symbols, outlines, references, exact declaration source, and TypeScript diagnostics.
- Hash-bound `prepare → review → apply` operations for project-wide symbol renames and body replacements.
- Persistent CLI plans with workspace/config fingerprints, cooperative locks, exact postimages, conservative rollback, and idempotent receipts.
- Declarative batch CLI with bounded fan-out, deterministic aggregation, compact `emit`, and persisted prepare plans.
- Bundled `structural-code-editing` skill for Claude Code and Hermes.
- Interactive and non-interactive agent setup that detects clients, installs the skill, registers the MCP server, verifies its tools, and replays safely.
- Yarn 4 package workflow with dependency lifecycle scripts disabled and isolated installed-tarball smokes.

### Security

- New TypeScript diagnostics fail a prepared mutation closed unless explicitly reviewed with `allow_new_errors`.
- Apply rejects stale workspaces, changed configs/sources, mismatched plan hashes, unsafe plan files, conflicting MCP registrations, and conflicting skill content.
- Inputs, outputs, operation stores, subprocesses, batch fan-out, plan lifetime, and filesystem access are bounded.

[0.6.0]: https://github.com/yailPeralta/ast-mcp-server/releases/tag/v0.6.0
[0.5.1]: https://github.com/yailPeralta/ast-mcp-server/releases/tag/v0.5.1
[0.5.0]: https://github.com/yailPeralta/ast-mcp-server/releases/tag/v0.5.0
[0.4.0]: https://github.com/yailPeralta/ast-mcp-server/releases/tag/v0.4.0
[0.3.0]: https://github.com/yailPeralta/ast-mcp-server/releases/tag/v0.3.0
