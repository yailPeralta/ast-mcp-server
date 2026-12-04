# Tasks: Safe git conflict resolution

## Review Workload Forecast

| Field                   | Value                                                                                            |
| ----------------------- | ------------------------------------------------------------------------------------------------ |
| Review budget           | 800 changed lines per PR (committed golden fixtures excluded)                                    |
| Estimated changed lines | ~3.3k authored across 6 PRs (1a ~520, 1b ~480, 1c ~580, 2a ~520, 2b ~620, 2c ~600)               |
| 400-line budget risk    | High as a single PR (~3.3k); Medium per slice (every PR is 480-620, all under 800 but above 400) |
| Chained PRs recommended | Yes                                                                                              |
| Suggested split         | 1a -> 1b -> 1c (read-only) -> 2a -> 2b -> 2c (resolution)                                        |
| Delivery strategy       | auto-chain                                                                                       |
| Chain strategy          | stacked-to-main (chosen 2026-12-02)                                                              |

Decision needed before apply: No (budget 800, auto-chain, stacked-to-main decided).
Chained PRs recommended: Yes
Chain strategy: stacked-to-main
400-line budget risk: High

### Conventions

- Issue-first: 6 GitHub issues (one per PR, optionally under one tracker issue). Each PR has `Closes #N` (or `Refs` on the tracker) and exactly one `type:*` label (`type:feature` for 1a-2c). Create each issue before its branch.
- Branch/base. stacked-to-main: each PR targets main, opened after the previous one merged (or targets the previous branch and is retargeted before the parent branch is deleted; `gh pr edit --base` fails here, so retarget via the web or recreate). feature-branch-chain: PR 1a targets the tracker branch, each later PR targets the previous PR branch. Branches: `feat/<N>-conflict-markers`, `-state-inventory`, `-get-conflicts`, `-resolve-seams`, `-resolve-operation`, `-resolve-tool`.
- Each PR is independently green: `yarn format:check` (tracked files), `yarn lint`, `yarn typecheck`, `yarn test`, `yarn build`. Unwired PRs (1a, 1b, 2a) change no contract and no pin.
- Strict TDD inside every unit: RED test task, then GREEN, then REFACTOR. Work-unit commits (conventional, no AI attribution); tests live in the commit of the behaviour they verify.
- Goldens under `test/fixtures/conflicts/**` do not count toward the 800 lines.
- Tick the matching spec scenario when its task lands. Error codes stay in the closed public set; no new code.
- No token-savings claim anywhere until task 3.11 lands (PR 1c).

### Suggested Work Units

| Unit | Goal                                                            | PR (base) | Focused test command                                                                                               | Runtime harness                                              | Rollback boundary                               |
| ---- | --------------------------------------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------ | ----------------------------------------------- |
| 1    | Pure parse/classify module, goldens, generator                  | 1a (main) | `yarn vitest run test/git-conflict-markers.test.ts test/git-conflict-fixtures-provenance.test.ts`                  | N/A: pure module, not wired                                  | revert 3 new src/test files, generator, goldens |
| 2    | State and inventory adapters                                    | 1b (1a)   | `yarn vitest run test/git-conflict-state.test.ts test/git-conflict-inventory.test.ts`                              | N/A: not wired to a tool                                     | revert 2 new services and tests                 |
| 3    | `ast_get_conflicts`, optional catalog entry, pins, A/B          | 1c (1b)   | `yarn vitest run test/get-conflicts.test.ts test/tool-catalog.test.ts test/tool-inventory.test.ts`                 | `yarn test:dsh-adapter`; `scripts/mcp-smoke.mjs` listing     | revert tool, catalog, pins together             |
| 4    | `resolveHunks`, JSON gate, `pinFiles`/`templateScope` seams     | 2a (1c)   | `yarn vitest run test/git-conflict-resolve.test.ts test/operations-seams.test.ts test/plan-hash-unchanged.test.ts` | N/A: seams inert for existing kinds, proven by hash goldens  | revert additive seams and resolve function      |
| 5    | `prepareResolveConflicts`, kind enums, integration              | 2b (2a)   | `yarn vitest run test/conflict-resolution-operation.test.ts test/apply-operation.test.ts`                          | Linux apply roundtrip under the apply guard                  | revert operation module and kind enum values    |
| 6    | `ast_resolve_conflicts`, schema, pins, ADR, skill, docs, canary | 2c (2b)   | `yarn vitest run test/resolve-conflicts.test.ts test/tool-catalog.test.ts test/declared-tool-contracts.test.ts`    | Real-project canary on scratch copy of agd-transportes-front | revert tool, pins, docs together                |

## Spec scenario coverage map

| Spec / requirement                                                                                             | Tasks             |
| -------------------------------------------------------------------------------------------------------------- | ----------------- |
| inventory: marker grammar (diff3, size 9 + CRLF, zdiff3), false positives, malformed                           | 1.1-1.4           |
| inventory: hunk ids (stable, in-hunk edit, outside edit, identical via `k`)                                    | 1.5, 1.6          |
| inventory: classification (identical, base, no base, whitespace, template)                                     | 1.7, 1.8          |
| inventory: roles and every state (merge, rebase, cherry-pick, revert, ambiguous, none, no repo, worktree)      | 2.1, 2.2          |
| inventory: file classes, inventory-only hints, binary, tsconfig, project fallback                              | 2.3-2.6           |
| inventory: bounded output, hunk cap, scan bound, no side effects, clean tree                                   | 2.5-2.8, 3.1-3.4  |
| inventory: strict input, registration                                                                          | 3.1-3.6           |
| resolution: choices, missing/duplicate/custom-without-text, ordering                                           | 4.1-4.4, 5.1-5.4  |
| resolution: confinement, marker in custom, CRLF preserved                                                      | 4.1-4.4           |
| resolution: stale id (prepare) and stale plan (apply)                                                          | 5.3, 5.8          |
| resolution: multi-file, partial refused, masked-error, program vs aux routing                                  | 5.1-5.6           |
| resolution: gates (TS block, JSON invalid/duplicate, syntax_only, lockfile INVALID_INPUT, incomplete evidence) | 4.5-4.8, 5.5-5.7  |
| resolution: error mapping, truncated walk, NOT_FOUND, cancel, `.git` untouched, platform                       | 5.9-5.14, 6.1-6.3 |
| template-check: scope, compiler-cli missing, opt-in block, TS-only absent, component TS edit, rename unchanged | 4.9-4.12, 5.7     |
| contracts: slice 1 and slice 2 pins, canary pin source, silent drift, lifecycle                                | 3.5-3.8, 6.4-6.7  |
| resolution: no unmeasured savings claims (docs scan)                                                           | 3.11, 6.10, 6.12  |

## PR 1a: Pure markers module (~520, base main)

Start: main. End: `parseConflicts`, `classifyHunk` exported and tested on strings; goldens proven against real git; nothing wired.

### Unit 1: parse and classify

- [x] 1.1 RED `test/git-conflict-markers.test.ts` (grammar): merge/diff3/zdiff3 goldens, size 7 and 9, CRLF, BOM, EOF, empty sides, stray `=======`, indented marker, other-size marker as content.
- [x] 1.2 RED malformed: unclosed, nested, `missing_separator` return `{status:"malformed", line, reason}` and no partial hunks.
- [x] 1.3 GREEN create `src/services/git-conflict-markers.ts` with `ConflictHunk`/`ConflictParse` types and `parseConflicts(text, file)` (UTF-16 offsets, per-hunk EOL, sides verbatim).
- [x] 1.4 RED+GREEN `labels` sanitized to 80 chars; `style` is `merge` or `diff3` (zdiff3 reported as `diff3`).
- [x] 1.5 RED hunk id: stable on rerun, changes on in-hunk edit, unchanged on outside edit or earlier hand resolution, `k` distinguishes identical hunks.
- [x] 1.6 GREEN `hunk_id = hex16(sha256("ast-conflict-v1\0"+path+"\0"+k+"\0"+utf8(hunkText)))`.
- [x] 1.7 RED `classifyHunk(text, hunk, syntax)`: `identical` (suggestion `current`), `one_side_equals_base` (changed side), no-base never emits it, `whitespace_only` for TS/JSON via scanner tokens (suggestion null), template whitespace is `needs_judgment`.
- [x] 1.8 GREEN implement `classifyHunk`. REFACTOR. Commit `feat(conflicts): parse and classify git conflict hunks`.

### Unit 1b: fixture generator and provenance

- [x] 1.9 RED `test/git-conflict-fixtures-provenance.test.ts`: regenerate into a temp dir and byte-compare to `test/fixtures/conflicts/**`; skip with a reported reason when git is absent or older than 2.35.
- [x] 1.10 GREEN `scripts/generate-conflict-fixtures.mjs` with pinned env (`GIT_CONFIG_NOSYSTEM=1`, temp `HOME`, fixed identity and dates, `-c merge.conflictStyle=merge|diff3|zdiff3`); scenarios: merge, rebase, cherry-pick, revert, CRLF, size 9. Commit goldens separately (`test(conflicts): add generated conflict goldens`).
- [x] 1.11 Verify: format, lint, typecheck, test, build; open PR 1a (`type:feature`).

## PR 1b: State and inventory adapters (~480, base 1a)

Start: 1a. End: `readRepositoryState` and `collectConflictInventory` tested on temp trees; no git subprocess; not wired.

### Unit 2: `.git` state

- [x] 2.1 RED `test/git-conflict-state.test.ts` on synthesized `.git` trees: each of merge, rebase (`rebase-merge/`), rebase (`rebase-apply/rebasing`), am (`applying`), cherry_pick, revert with role meanings; several state files give `ambiguous` + `unverified`; `rebase-apply/` without `rebasing`/`applying` is `ambiguous`; none gives `none_detected`.
- [x] 2.2 RED discovery: walk up from nested project root; `.git` file with relative and absolute `gitdir:` followed once; missing `.git` gives `no_repository`; state files capped at 4 KiB; `.git/index` never opened (spy on fs).
- [x] 2.3 GREEN create `src/services/git-conflict-state.ts` (`RepositoryOperation`, roles, fixed names only).

### Unit 2b: inventory

- [x] 2.4 RED `test/git-conflict-inventory.test.ts` classes: `.ts/.tsx` typescript, template in `listTemplateFiles`, other `.json`, lockfile names, generated paths, tsconfig chain `project_config`, YAML/MD/`requirements.txt`/`README.sh` `unsupported` (one test per class), binary with opener prefix listed and content withheld, binary without prefix skipped, non-UTF-8 `non_utf8`, malformed with `{line, reason}`; every `resolvable:false` has a `hint`.
- [x] 2.5 RED outside cases: ts outside program `outside_program`, template outside evidence (including incoming-only `templateUrl`) `outside_template_evidence`, load failure gives `project_unavailable` while JSON and inventory-only classes are unaffected.
- [x] 2.6 RED bounds: >50 000 entries or >4 MiB files set `scan.truncated` with reason; symlinks, `.git`, `node_modules`, `.yarn` skipped; `inventory_hash` stable and drift-sensitive; flattened `(file, line)` pagination.
- [x] 2.7 GREEN create `src/services/git-conflict-inventory.ts` (bounded walk, first-match class rules, hashing).
- [x] 2.8 REFACTOR; assert no subprocess spawned and workspace bytes unchanged. Verify, commit `feat(conflicts): add git state and conflict inventory adapters`, open PR 1b.

## PR 1c: `ast_get_conflicts` (~580, base 1b)

Start: 1b. End: read tool registered as `optional`, pins re-baselined, A/B measured, README stub.

### Unit 3: tool and ripple

- [x] 3.1 RED `test/get-conflicts.test.ts`: clean tree (empty list, `coverage:"markers_only"`, `limitations` of three codes), missing/invalid root (`INVALID_INPUT`/`PROJECT_NOT_FOUND`), strict input rejects unknown property, defaults (limit 20, context 2, max_side_lines 40), side over 8 KiB cut with `omitted_lines`, `has_more`/`remaining`/`next_offset`, repository roles per operation.
- [x] 3.2 RED no side effects: workspace hash, `.git/index` bytes and state files identical after the call.
- [x] 3.3 GREEN create `src/tools/get_conflicts.ts` (JSON-only output, declared output schema, `additionalProperties:false`, description states zdiff3-as-diff3 and markers-only).
- [x] 3.4 GREEN register in `src/tools/catalog.ts` as `compatibility:"optional"`, `batch:"read"` (pinned host set in `agent-targets.ts` unchanged).
- [x] 3.5 RED update counts and expectations in `test/tool-catalog.test.ts`, `test/mcp.integration.test.ts`, `test/batch.test.ts`, `test/agent-targets.test.ts`, `test/declared-tool-contracts.test.ts`.
- [x] 3.6 GREEN re-pin `tools_list_sha256` in `test/fixtures/tool-inventory.json`, `scripts/registry-consumer-smoke.mjs`, `scripts/canary-local-mcp.mjs` (canary value from its own guard=allow run), `test/fixtures/declared-tool-contracts.json`; update `scripts/mcp-smoke.mjs`.
- [x] 3.7 Verify existing three prepare tools' contracts unchanged (silent-drift test). Run `yarn test:dsh-adapter`.
- [x] 3.8 README stub section for `ast_get_conflicts` with coverage and limitation text; no savings claim.

### Unit 3b: token-savings A/B

- [x] 3.9 RED `test/benchmark-conflicts.test.ts`: report shape only (scenario label, whole-file-read bytes/tokens vs `ast_get_conflicts` payload, no timing assertion).
- [x] 3.10 GREEN `scripts/benchmark-conflicts.mjs` and `benchmark:conflicts` package script; scenario-labelled A/B on committed conflict goldens.
- [x] 3.11 Run it; record the table in `docs/spikes/conflict-token-ab.md` and Engram `sdd/2026-12-02-safe-git-conflict-resolution/benchmark`. Savings wording is allowed only if it cites this table.
- [x] 3.12 Commits per unit; verify all gates; open PR 1c (base 1b). CHANGELOG Unreleased entry for the read tool (new tool, pin re-baseline).

## PR 2a: Resolve function and operation seams (~520, base 1c)

Start: 1c. End: `resolveHunks`, JSON gate and the three `operations.ts` seams exist; no contract change; existing hashes proven unchanged.

### Unit 4: resolveHunks and gates

- [x] 4.1 RED `test/git-conflict-resolve.test.ts`: each choice (`current`, `incoming`, `both_current_first`, `both_incoming_first`), `both_incoming_first` yields incoming then current with markers removed, custom EOL normalized with a single trailing EOL.
- [x] 4.2 RED confinement: gaps between hunks byte-equal (CRLF preserved); a forced outside write throws `confinement_violation`.
- [x] 4.3 RED markers: custom text with a lone marker line of size >= hunk size throws `marker_in_replacement`; a residual marker throws `residual_conflict`.
- [x] 4.4 GREEN `resolveHunks(text, hunks, picks)` in `git-conflict-markers.ts` with typed `ConflictResolutionError` and self-verification (re-parse is `clean`).
- [x] 4.5 RED JSON gate: invalid JSON and duplicate keys in any object throw `MUTATION_BLOCKED` even with `allow_new_errors`; valid JSON reports `json_parse`/`syntax_only`.
- [x] 4.6 GREEN JSON gate (`JSON.parse` plus `ts.parseJsonText` duplicate-key walk) in `src/services/conflict-resolution-operation.ts` (gate helpers only).
- [x] 4.7 RED+GREEN gate report builder: `{gate, strength}` mapping (TS compiler, template advisory, JSON syntax_only, confinement structural).
- [x] 4.8 REFACTOR; commit `feat(conflicts): resolve hunks with byte confinement and JSON gate`.

### Unit 4b: operations seams

- [x] 4.9 RED `test/plan-hash-unchanged.test.ts`: v2 and v3 plan-hash goldens for every existing kind captured on unmodified code, plus `currentWorkspaceHash` unchanged when no pinned files.
- [x] 4.10 RED `test/operations-seams.test.ts`: `PlanOptions.pinFiles` runs inside the lock before `workspaceBefore` and merges into before/comparison/after snapshots; `currentWorkspaceHash` adds the hash of non-created planned files missing from the snapshot; `PlanMutation.templateScope` triggers the template check when non-empty and rename behavior is unchanged.
- [x] 4.11 GREEN `src/services/operations.ts`: `pinFiles`, `templateScope`, `templateCheckInput(paths)`, `currentWorkspaceHash` pinned files (default empty set).
- [x] 4.12 GREEN `src/services/angular-templates.ts`: `templatesOwnedBy(files, context)`; test that an incoming-only `templateUrl` is not resolved. Verify, open PR 2a.

## PR 2b: `prepareResolveConflicts` (~620, base 2a)

Start: 2a. End: operation kind prepares and applies through the existing chain; the tool is not yet registered.

### Unit 5: operation layer

- [x] 5.1 RED `test/conflict-resolution-operation.test.ts` complete choices on two TS hunks give `kind:"resolve_conflicts"` with `plan_hash`; prepare writes nothing (workspace hash unchanged).
- [x] 5.2 RED two conflicted TS files: one plan covers both; resolving only one file's hunks throws `MUTATION_BLOCKED` naming the other file's hunks (masked-error case); malformed conflicted program file elsewhere throws `MUTATION_BLOCKED`.
- [x] 5.3 RED request errors: duplicate id, `text` without `custom`, `custom` without `text`, size limits `INVALID_INPUT`; unknown or edited id `STALE_WORKSPACE`; targeting lockfile/tsconfig/`resolvable:false` file `INVALID_INPUT`.
- [x] 5.4 RED routing: program file goes through `createSourceFile(overwrite)`, template and non-program JSON through `auxiliaryEdits` with `expectedHash`; `affected_files` equals the resolved set.
- [x] 5.5 RED gates: a TS syntax-error resolution gives a blocked plan (not a throw) unless `allow_new_errors`; incomplete TS delta never reported verified.
- [x] 5.6 RED pinned JSON drift between prepare and apply gives `CONFLICT` and writes nothing.
- [x] 5.7 RED template scope on the Angular v20 matrix: resolved template breaking a binding gives `completed` + `added_errors`; compiler-cli missing gives `unavailable/compiler_cli_missing`; `block_on_template_errors` blocks; TS-only plan without external template has no `template_diagnostics` and no worker; component TS edit checks its owned template; plan hashes v3 with template edits, v2 without.
- [x] 5.8 RED `.git` tree hash identical after prepare and after apply, with a staged entry present and with an empty index (Linux, apply guard).
- [x] 5.9 RED truncated walk inside the lock gives `INCOMPLETE_EVIDENCE`; no markers gives `NOT_FOUND`; cancelled prepare gives `REQUEST_CANCELLED` and writes nothing.
- [x] 5.10 GREEN `prepareResolveConflicts` in `src/services/conflict-resolution-operation.ts`: single inventory in `pinFiles` cached in the closure, coverage check, picks, routing, gates, report; `mutate` re-derives hunks and `planAuxiliaryFiles` re-verifies hashes.
- [x] 5.11 GREEN add `resolve_conflicts` to `OperationKind` in `src/services/operations.ts`, the persisted kind enum in `src/services/operation-plan-file.ts`, and the `apply_operation` output enum in `src/tools/apply_operation.ts` (older-binary import fails closed; test it).
- [x] 5.12 RED+GREEN apply roundtrip on Linux: files equal updated hashes, receipt exists.
- [x] 5.13 Pin churn: `apply_operation` output enum changes `tools/list`; re-pin the three digests plus declared-contract fixture in this PR (canary from its own guard=allow run) and update the apply tests/catalog counts.
- [x] 5.14 REFACTOR; verify all gates; open PR 2b.

## PR 2c: `ast_resolve_conflicts`, docs and canary (~600, base 2b)

Start: 2b. End: prepare tool registered, ADR/skill/README/CHANGELOG shipped, real-project canary recorded.

### Unit 6: tool, schema, pins

- [x] 6.1 RED `test/resolve-conflicts.test.ts`: strict nested input (`additionalProperties:false`), 1..2000 resolutions, defaults false, output carries `resolution.files[].checks[]`, missing root errors.
- [x] 6.2 RED non-Linux catalog: `ast_resolve_conflicts` present, `ast_apply_operation` absent; the three existing prepare tool contracts unchanged.
- [x] 6.3 GREEN `src/tools/resolve_conflicts.ts`, `ResolveConflictsOutputSchema` in `src/tools/operation-schema.ts` (shared `PreparedOperationOutputSchema` enum untouched), register in `src/tools/catalog.ts`.
- [x] 6.4 RED update counts in `test/tool-catalog.test.ts`, `test/mcp.integration.test.ts`, `test/batch.test.ts`, `test/agent-targets.test.ts`, `test/declared-tool-contracts.test.ts`.
- [x] 6.5 GREEN re-pin the three digest literals and declared-contracts fixture; canary pin from its own guard=allow run; update `scripts/mcp-smoke.mjs`.
- [x] 6.6 Silent-drift and declaration-lifecycle tests stay green.

### Unit 6b: docs, ADR, skill

- [x] 6.7 RED docs test: README and skill describe `markers_only` coverage, complete coverage, gate strengths, tsconfig manual resolution, and contain no uncited savings claim.
- [x] 6.8 GREEN `docs/adr/0018-filesystem-only-conflict-resolution.md` (markers-only, no subprocess keeps invariant 8, pinned files outside snapshot, complete coverage, tsconfig stays inventory-only).
- [x] 6.9 GREEN README sections for both tools; `skills/structural-code-editing/**` (SKILL.md, references) with the get-then-resolve workflow; bump skill version only if the installer fixtures require it (follow the 0.17.0 predecessor procedure).
- [x] 6.10 GREEN `CHANGELOG.md` Unreleased: two tools, `resolve_conflicts` kind, digest re-baselines, markers-only limitation, A/B reference from `docs/spikes/conflict-token-ab.md`.
- [x] 6.11 Update spec sync: tick scenarios in the four delta specs. (The delta specs carry no checkbox syntax, so nothing is edited there; scenario coverage is by `test/resolve-conflicts.test.ts`, `test/conflict-resolution-operation.test.ts`, the catalog/Harness tests and `test/conflict-docs.test.ts`.)

### Unit 6c: real-project canary (gate before opening PR 2c)

- [x] 6.12 Copy `/home/yail/Documentos/agd-transportes-front` to a scratch dir (never edit the original; skip `node_modules` only if symlinked). Inject a synthetic conflict in one `.ts` and one `.html` file plus a conflicted `package.json` and `package-lock.json`.
- [x] 6.13 Run `ast_get_conflicts` against the copy (built server): assert classes, `resolvable` flags, roles `none_detected`, `scan.truncated=false`, `.git` bytes unchanged; then `ast_resolve_conflicts` prepare only on the copy and record gates and any `template_diagnostics`. (Known limitation found here: a conflicted `package.json` turns the template into `resolvable:false`/`outside_template_evidence`; accepted for this slice and tracked in #581.)
- [x] 6.14 Record results in Engram `sdd/2026-12-02-safe-git-conflict-resolution/canary` and the PR 2c body; a failure stops the PR. Verify all gates, open PR 2c with `Closes #<tracker>`.

## Order and parallelism

- Sequential across PRs: 1a -> 1b -> 1c -> 2a -> 2b -> 2c (each needs the previous seam; PR 2a's tests need 1c's catalog only for pins, so 2a could start after 1b on a feature-branch-chain).
- Within PRs: 1.9-1.10 (generator) is parallel with 1.1-1.8; 2.1-2.3 (state) is parallel with 2.4-2.7 (inventory); 4.1-4.8 (resolve) is parallel with 4.9-4.12 (seams); 6.7-6.10 (docs) is parallel with 6.1-6.6.
- Pins (3.6, 5.13, 6.5) must land in the same commit as the schema or catalog change.

## Risks

- PRs 1c, 2b, 2c sit at 580-620 lines; if any passes 800 at its pin task, split docs (6.7-6.11) or A/B (3.9-3.12) into a following PR.
- `apply_operation` output enum changes `tools/list` in PR 2b, so 2b also re-pins (design assigned pins to 2c); this is a deliberate deviation.
- Chain strategy is stacked-to-main; retargeting needs care (retarget before deleting the base branch).
- Real-project canary depends on the local copy; the original project is never modified.
