# Verification Report: Safe git conflict resolution

Change: `2026-12-02-safe-git-conflict-resolution`
Mode: Strict TDD (test runner: vitest 5), artifact store hybrid
Verified tree: branch `docs/584-conflict-ab-changelog` (main at b4bfbbf plus fcfc7ca, a CHANGELOG line and the tick of task 3.12)
Verdict: PASS WITH WARNINGS (0 CRITICAL, 2 WARNING, 3 SUGGESTION). Ready to archive.

## Completeness

| Metric         | Value |
| -------------- | ----- |
| Tasks total    | 71    |
| Tasks ticked   | 71    |
| Tasks unticked | 0     |

Every ticked task was checked against the code state: test files for every RED task exist and pass, the GREEN modules exist
(`src/services/git-conflict-markers.ts`, `git-conflict-state.ts`, `git-conflict-inventory.ts`, `conflict-resolution-operation.ts`,
`src/tools/get_conflicts.ts`, `src/tools/resolve_conflicts.ts`), `docs/adr/0018-filesystem-only-conflict-resolution.md`,
`docs/spikes/conflict-token-ab.md` and `scripts/benchmark-conflicts.mjs` exist, and the skill is at 4.11.0.

### Recorded deviations (judged)

| Deviation                                                                              | Judgment                                                                                                                                                                                           |
| -------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| (a) `apply_operation` output enum re-pinned in slice 2b                                | Acceptable. The declared-contracts spec requires the pin in the same PR as the schema change; 2b changed the enum, so 2b had to re-pin. Keeps every PR green.                                      |
| (b) 6.11 edited no spec file                                                           | Acceptable. The four delta specs carry no checkbox syntax. Scenario coverage is evidenced by the matrix below.                                                                                     |
| (c) canary limitation on 6.13                                                          | Resolved. #583 landed and issue #581 is CLOSED. Test `conflict-resolution-operation.test.ts > template scope > keeps a conflicted template resolvable when package.json is conflicted too` passes. |
| (d) skill 4.10.0 -> 4.11.0, predecessor bytes checked only against git release commits | Acceptable with a WARNING (W3): the installer/validator tests pass, but the byte equality of the predecessor was a manual check and is not re-provable from the tree alone.                        |
| (e) slices 2a/2b exceeded their line forecasts                                         | Acceptable. Process only, no behavioural impact (2a: 1088+/32-, 795 of them tests; 2b/2c stayed under the 800 guard per apply-progress).                                                           |

## Build and test execution

Commands run from the repository root. `env -u GIT_EDITOR` used for the suite.

| Gate                 | Command                                            | Exit | Result                                                                                      |
| -------------------- | -------------------------------------------------- | ---- | ------------------------------------------------------------------------------------------- |
| Format               | `yarn run format:check`                            | 0    | All matched files use Prettier code style                                                   |
| Lint                 | `yarn run lint`                                    | 0    | no output                                                                                   |
| Typecheck            | `yarn run typecheck`                               | 0    | no output                                                                                   |
| Suite                | `env -u GIT_EDITOR yarn run test`                  | 0    | phase 1: 135 files passed, 2529 tests passed, 11 skipped; phase 2: 3 files, 26 tests passed |
| MCP smoke            | `yarn run test:mcp`                                | 0    | `status: ok`, `tool_count: 18`                                                              |
| DSH adapter          | `yarn run test:dsh-adapter`                        | 0    | completed, `cleanup: ok`                                                                    |
| Focused covering set | `yarn run vitest run` on 15 conflict-related files | 0    | 15 files, 212 tests passed                                                                  |

Neither known intermittent failure (`Publication primitive timed out`, `agent-setup` guarded-add) occurred; no rerun was needed.
`git status` is clean apart from this report. `yarn build` and coverage were not run (not requested); coverage analysis skipped, no coverage run in scope.

## TDD compliance

| Check                       | Result         | Details                                                                                                                                                                                                       |
| --------------------------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TDD evidence reported       | Partial        | apply-progress (Engram #4158) records RED-then-GREEN narrative for Unit 6 (failing counts before production code) and gate results, but has no per-task "TDD Cycle Evidence" table for tasks 1.x-5.x (see W1) |
| All tasks have tests        | OK             | 13 conflict test files exist, one or more per unit                                                                                                                                                            |
| RED confirmed (tests exist) | OK             | 13/13 files exist                                                                                                                                                                                             |
| GREEN confirmed             | OK             | all 13 files pass now (212 tests in the focused run, and in the full suite)                                                                                                                                   |
| Triangulation               | OK             | multi-case tests for every choice, class, state, and error code (e.g. 6 state operations, 7 request errors, 4 choices)                                                                                        |
| Safety net                  | Not verifiable | squash merges remove per-commit evidence                                                                                                                                                                      |

### Assertion quality audit

Scanned the 13 new test files. No tautologies, no ghost loops (loops run over non-empty collections asserted earlier, e.g. `affected_files`, fixture names), no type-only assertions standing alone (`toBeDefined` at `git-conflict-markers.test.ts:27` and `resolve-conflicts.test.ts:70` are followed by value assertions). Empty-collection assertions each have a non-empty companion (`get-conflicts.test.ts:68-69` vs the hunk tests; `git-conflict-inventory.test.ts:90,105,118` are false-positive controls with companions at the "shows hunks" test; `git-conflict-state.test.ts:145` asserts `seen.length > 0` first). Mock use is low (<= 5 spies per file against 14-62 assertions). Assertion quality: 0 CRITICAL, 0 WARNING.

### Test layers

All tests are vitest. Pure unit: markers, state, resolve, gates, plan-hash. Integration (real project fixtures, real apply under the Linux guard, in-memory MCP client): inventory, get-conflicts, resolve-conflicts, operation, seams, mcp.integration. No browser E2E (not applicable).

## Spec compliance matrix

71 scenarios across 21 requirements: 71 COMPLIANT, 0 PARTIAL, 0 MISSING. A scenario is counted compliant only when a covering test passed in this run.

### git-conflict-inventory (33 scenarios)

| Scenario                            | Covering tests (file > test)                                                                                                                                                                             | Status    |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| Clean tree                          | get-conflicts > reports a clean tree as an empty list with markers_only coverage                                                                                                                         | COMPLIANT |
| No side effects                     | get-conflicts > has no side effects: no subprocess, no writes, tree and index unchanged; git-conflict-inventory > side effects > spawns no subprocess...; git-conflict-state > never opens the git index | COMPLIANT |
| Missing project root                | get-conflicts > rejects a missing or invalid project root with the existing public codes                                                                                                                 | COMPLIANT |
| Project fails to load               | git-conflict-inventory > falls back to project_unavailable...; get-conflicts > degrades to a best-effort inventory when the project fails to load                                                        | COMPLIANT |
| diff3 hunk                          | git-conflict-markers > parses a diff3 hunk with a base side                                                                                                                                              | COMPLIANT |
| Custom marker size and CRLF         | git-conflict-markers > supports marker size 9 and CRLF, treating 7-char lines inside as content; real-git golden size-9 and crlf                                                                         | COMPLIANT |
| zdiff3 trimmed context              | git-conflict-markers > keeps hoisted zdiff3 lines outside the hunk bounds; reports style, size and EOL per scenario, with zdiff3 as diff3                                                                | COMPLIANT |
| Literal marker in documentation     | git-conflict-markers > ignores stray separators, closers, indented and non-marker lines; inventory > skips a clean false positive...                                                                     | COMPLIANT |
| Unterminated block                  | git-conflict-markers > unclosed yields no partial hunks; inventory > reports non-UTF-8 and malformed files as inventory-only                                                                             | COMPLIANT |
| Nested markers                      | git-conflict-markers > nested yields no partial hunks                                                                                                                                                    | COMPLIANT |
| Merge                               | git-conflict-state > ["MERGE_HEAD"] gives merge; get-conflicts > shows a hunk with roles, labels, context                                                                                                | COMPLIANT |
| Rebase                              | git-conflict-state > ["rebase-merge/"] and ["rebase-apply/rebasing"] give rebase                                                                                                                         | COMPLIANT |
| Cherry-pick and revert              | git-conflict-state > ["CHERRY_PICK_HEAD"] gives cherry_pick; ["REVERT_HEAD"] gives revert                                                                                                                | COMPLIANT |
| Several state files                 | git-conflict-state > reports several state files as ambiguous with unverified roles; rebase-apply without rebasing or applying as ambiguous                                                              | COMPLIANT |
| No state files                      | git-conflict-state > reports none_detected for a repository without state files                                                                                                                          | COMPLIANT |
| No repository                       | git-conflict-state > reports no_repository without a .git                                                                                                                                                | COMPLIANT |
| Stable ids                          | git-conflict-markers > is 16 lowercase hex and stable on rerun; inventory > keeps the inventory hash stable and sensitive to drift                                                                       | COMPLIANT |
| Edit inside the hunk changes the id | git-conflict-markers > changes on an in-hunk edit and with the path                                                                                                                                      | COMPLIANT |
| Edit outside the hunk keeps the id  | git-conflict-markers > is unchanged by outside edits or earlier hand resolution                                                                                                                          | COMPLIANT |
| Identical hunks in one file         | git-conflict-markers > distinguishes byte-identical hunks through k                                                                                                                                      | COMPLIANT |
| Identical sides                     | git-conflict-markers > identical sides suggest current                                                                                                                                                   | COMPLIANT |
| One side equals base                | git-conflict-markers > current equal to base suggests incoming and vice versa                                                                                                                            | COMPLIANT |
| No base available                   | git-conflict-markers > never emits one_side_equals_base without a base                                                                                                                                   | COMPLIANT |
| Whitespace only                     | git-conflict-markers > whitespace-only differences in TS and JSON have no suggestion                                                                                                                     | COMPLIANT |
| Template whitespace                 | git-conflict-markers > never treats template or other whitespace differences as whitespace_only                                                                                                          | COMPLIANT |
| Supported types                     | git-conflict-inventory > shows hunks with their own gate for ts, template and json files                                                                                                                 | COMPLIANT |
| Lockfile                            | git-conflict-inventory > lists package-lock.json / yarn.lock as inventory-only lockfile                                                                                                                  | COMPLIANT |
| tsconfig                            | git-conflict-inventory > lists tsconfig.base.json as inventory-only project_config; classifies a tsconfig chain member by evidence                                                                       | COMPLIANT |
| Markdown or YAML                    | git-conflict-inventory > lists notes.yml / README.md / requirements.txt / README.sh as inventory-only unsupported                                                                                        | COMPLIANT |
| Binary file                         | git-conflict-inventory > lists a binary with an opener prefix without content, and skips one without                                                                                                     | COMPLIANT |
| Hunk cap                            | get-conflicts > paginates hunks with remaining and next_offset; inventory > paginates hunks flattened by (file, line)                                                                                    | COMPLIANT |
| Scan bound                          | git-conflict-inventory > truncates on the entry limit and on oversized files                                                                                                                             | COMPLIANT |
| Strict input                        | get-conflicts > rejects unknown input properties                                                                                                                                                         | COMPLIANT |

### git-conflict-resolution (27 scenarios)

| Scenario                                | Covering tests                                                                                                                                                                                                                                                | Status             |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| Complete choices                        | conflict-resolution-operation > complete choices > prepares one resolve_conflicts plan and writes nothing                                                                                                                                                     | COMPLIANT          |
| Missing choice                          | conflict-resolution-operation > workspace-wide coverage > refuses a partial choice inside one file                                                                                                                                                            | COMPLIANT          |
| Duplicate id                            | conflict-resolution-operation > request errors > rejects a duplicate hunk id as INVALID_INPUT                                                                                                                                                                 | COMPLIANT          |
| custom without text                     | conflict-resolution-operation > request errors > rejects custom without text as INVALID_INPUT (and text without custom)                                                                                                                                       | COMPLIANT          |
| Both-sides ordering                     | conflict-resolution-operation > puts incoming before current for both_incoming_first and removes the markers; git-conflict-resolve > applies both_incoming_first                                                                                              | COMPLIANT          |
| Stale hunk at prepare                   | conflict-resolution-operation > reports an unknown id and an id edited since the inventory as STALE_WORKSPACE                                                                                                                                                 | COMPLIANT          |
| Stale plan at apply                     | conflict-resolution-operation > refuses to apply after a pinned JSON file drifted and writes nothing; plan-hash-unchanged > refuses a plan whose workspace drifted, writing nothing; operations-seams > refuses to apply after the pinned file drifted        | COMPLIANT          |
| Prepare writes nothing                  | conflict-resolution-operation > prepares one resolve_conflicts plan and writes nothing                                                                                                                                                                        | COMPLIANT          |
| Resolution across files                 | conflict-resolution-operation > covers two conflicted files in one plan                                                                                                                                                                                       | COMPLIANT          |
| Partial resolution across files refused | conflict-resolution-operation > refuses to resolve one file while another keeps its hunks                                                                                                                                                                     | COMPLIANT          |
| Apply roundtrip                         | conflict-resolution-operation > apply roundtrip (staged entry, empty index); mcp.integration > applies a conflict resolution plan through ast_apply_operation                                                                                                 | COMPLIANT          |
| Write outside hunk                      | git-conflict-resolve > throws confinement_violation when a hunk reaches outside its marker block (unit); prepare maps ConflictResolutionError to MUTATION_BLOCKED at `conflict-resolution-operation.ts:282`, exercised by the marker-in-custom operation test | COMPLIANT (see S1) |
| Marker in custom text                   | conflict-resolution-operation > throws MUTATION_BLOCKED for a marker line in custom text; git-conflict-resolve > rejects a lone marker line of the hunk size in custom text                                                                                   | COMPLIANT          |
| Surrounding bytes preserved             | git-conflict-resolve > keeps bytes between hunks identical, CRLF included                                                                                                                                                                                     | COMPLIANT          |
| TS new error blocks                     | conflict-resolution-operation > blocks a plan that introduces a TypeScript error unless allow_new_errors is set                                                                                                                                               | COMPLIANT          |
| Invalid JSON refused                    | conflict-resolution-operation > throws MUTATION_BLOCKED for invalid JSON even with allow_new_errors; conflict-resolution-gates > throws MUTATION_BLOCKED naming a parse failure                                                                               | COMPLIANT          |
| Duplicate JSON key refused              | conflict-resolution-operation > throws MUTATION_BLOCKED for duplicate keys even with allow_new_errors                                                                                                                                                         | COMPLIANT          |
| Valid JSON states weakness              | resolve-conflicts > reports the strength of every gate for a mixed TypeScript and JSON plan; conflict-resolution-gates > maps each resolvable class to its gate strength                                                                                      | COMPLIANT          |
| Lockfile rejected                       | conflict-resolution-operation > rejects a hunk of a lockfile as INVALID_INPUT                                                                                                                                                                                 | COMPLIANT          |
| Compiler evidence incomplete            | conflict-resolution-operation > never reports a plan as verified when the diagnostics delta is incomplete                                                                                                                                                     | COMPLIANT          |
| Malformed program file elsewhere        | conflict-resolution-operation > refuses when another conflicted program file is malformed                                                                                                                                                                     | COMPLIANT          |
| Truncated walk                          | conflict-resolution-operation > reports INCOMPLETE_EVIDENCE when the walk is truncated inside the lock                                                                                                                                                        | COMPLIANT          |
| Nothing to resolve                      | conflict-resolution-operation > reports NOT_FOUND when no file has conflict markers                                                                                                                                                                           | COMPLIANT          |
| Index unchanged after apply             | conflict-resolution-operation > apply roundtrip: applies the plan and leaves .git byte-identical (staged entry; empty index)                                                                                                                                  | COMPLIANT          |
| Non-Linux host                          | mcp.integration > denies the apply tool while keeping reads, prepare and preview under the guard (17 tools equal the baseline minus apply, which includes ast_resolve_conflicts); tool-catalog > preserves ordered names...; agent-targets win32/darwin cases | COMPLIANT          |
| Cancelled prepare                       | conflict-resolution-operation > reports REQUEST_CANCELLED and writes nothing when cancelled during prepare                                                                                                                                                    | COMPLIANT          |
| Docs scan                               | conflict-docs > tool descriptions make no savings claim; makes no savings claim without citing the measured A/B table                                                                                                                                         | COMPLIANT          |

### declared-tool-contracts delta (5 scenarios)

| Scenario                       | Covering tests                                                                                                                                                                                       | Status    |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| Slice 1 pins                   | tool-catalog, declared-tool-contracts > declares both conflict tools as additions over the public baseline; registry-consumer pin equals tool-inventory pin; `yarn run test:mcp`                     | COMPLIANT |
| Slice 2 pins                   | same set plus `yarn run test:dsh-adapter` (tool_count 18) and mcp.integration guarded listing                                                                                                        | COMPLIANT |
| Canary pin source              | test/supervised-worker.integration.test.ts (canary pin) in the full suite; source of the value recorded in apply-progress                                                                            | COMPLIANT |
| Silent drift of existing tools | declared-tool-contracts > undeclared description drift / schema drift fail naming the tool; resolve-conflicts > keeps the shared kind enum and the three existing prepare outputs on their own kinds | COMPLIANT |
| Declaration lifecycle          | declared-tool-contracts > stale declaration fails stale_equals_public                                                                                                                                | COMPLIANT |

### angular-template-type-check delta (6 scenarios)

| Scenario                                         | Covering tests                                                                                                                                                                                                                                                                                    | Status    |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| Resolved template breaks a binding               | `test/operations-template-typecheck.integration.test.ts` > `conflict resolution on Angular 20` > `reports a resolution that breaks a binding as an added template error` (`completed`, one added error, not blocked) and `reports no added error for the resolution that keeps the valid binding` | COMPLIANT |
| Compiler-cli missing                             | conflict-resolution-operation > template scope > checks the template of an edited component and a resolved template (`unavailable`/`compiler_cli_missing`, template check labelled advisory)                                                                                                      | COMPLIANT |
| Opt-in blocking                                  | `test/operations-template-typecheck.integration.test.ts` > `conflict resolution on Angular 20` > `blocks the plan on the worsened delta only when block_on_template_errors is set`                                                                                                                | COMPLIANT |
| TS-only conflict plan without external templates | conflict-resolution-operation > runs no template check for a plan that edits TypeScript without an external template; operations-seams > does not run the check for an empty or absent scope                                                                                                      | COMPLIANT |
| Component TS edit checks its template            | conflict-resolution-operation > checks the owned template when only the component TypeScript is edited; operations-seams > runs the template check for a TypeScript-only plan when the scope is non-empty                                                                                         | COMPLIANT |
| Rename unchanged                                 | plan-hash-unchanged (rename v2 and v3 goldens); operations-seams > keeps a rename's checked templates equal to its edited templates                                                                                                                                                               | COMPLIANT |

## Design coherence

| Decision                                       | Evidence                                                                                                                                                                                | Status   |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| Filesystem only, no subprocess                 | `rg child_process\|spawn\|execFile` over the three new services and both tools: no match; subprocess-spy tests pass                                                                     | Followed |
| `.git/index` never opened                      | no `index` reference in `git-conflict-state.ts`; test spies on fs and asserts no `index` access with `seen.length > 0`                                                                  | Followed |
| Prepare writes nothing                         | "prepares one resolve_conflicts plan and writes nothing" passes                                                                                                                         | Followed |
| Pinned files (`pinFiles`)                      | operations-seams > PlanOptions.pinFiles (lock, merge into snapshots, drift) passes                                                                                                      | Followed |
| Complete workspace-wide coverage               | operation tests for partial file, partial hunk, other file, malformed program file pass                                                                                                 | Followed |
| tsconfig inventory-only                        | `project_config` in the inventory-only class set (`git-conflict-inventory.ts:190`); inventory and operation tests reject it (INVALID_INPUT)                                             | Followed |
| `PreparedOperationOutputSchema` enum untouched | `operation-schema.ts` kind enum still lists the 3 original kinds; the file diff over the change is 31 insertions, 0 deletions; `ResolveConflictsOutputSchema` extends it with a literal | Followed |
| Tool registered as `optional`                  | both descriptors set `compatibility: "optional"`; get: effect read/batch read; resolve: effect prepare/batch prepare; tool-catalog test pins the lists                                  | Followed |
| Roles from marker position                     | tests assert `current`/`incoming` labels and `unverified` meanings when ambiguous                                                                                                       | Followed |
| No new public error codes                      | only existing codes used in tests and mapping                                                                                                                                           | Followed |
| No version bump of plan hash                   | v2/v3 goldens unchanged                                                                                                                                                                 | Followed |

## Issues

### CRITICAL

None.

### WARNING

- W1. apply-progress (Engram #4158) has no per-task "TDD Cycle Evidence" table for tasks 1.x-5.x. RED/GREEN evidence is narrative and only itemised for Unit 6. Tests exist and pass, so the practical risk is low; the protocol artifact is incomplete.
- W2. Withdrawn after orchestrator review. The first pass reported the two Angular delta scenarios "Resolved template breaks a binding" and "Opt-in blocking" as PARTIAL because it missed the `resolve_conflicts` tests in `test/operations-template-typecheck.integration.test.ts` > `conflict resolution on Angular 20`. That file runs in the second phase of `yarn run test`; its three conflict tests were rerun alone and passed (3 passed, 18 skipped by the name filter).
- W3. Skill bump 4.10.0 -> 4.11.0: predecessor byte-equality was verified manually against release commits, not by a test in the tree.

### SUGGESTION

- S1. Add an operation-level test that a confinement violation surfaces as `MUTATION_BLOCKED` (today it is unit-tested in `resolveHunks` and the shared catch is exercised through marker-in-custom).
- S2. `docs/spikes/conflict-token-ab.md` says "Commit: afa1ff1 plus this change (uncommitted at measurement time)"; consider re-running or noting the final commit so the citation is reproducible. The doc and CHANGELOG correctly state that the tool payload is larger on tiny files.
- S3. apply-progress still reads "6.13 OPEN, A/B never done"; refresh the Engram mirror before archive so it matches the merged state.

## Final verdict

PASS WITH WARNINGS. All gates exit 0, all 71 tasks are ticked and match the code, and all 71 scenarios have a passing covering test. No CRITICAL issue: the change is ready to archive.
