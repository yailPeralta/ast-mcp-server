# Exploration: safe, fast, cheap git conflict resolution

## Current State

- **Pipeline to reuse.** `createPlan` (`src/services/operations.ts:479`) takes the project lock, builds a fresh ts-morph project and a workspace snapshot (`workspace_hash`), observes diagnostics before and after (`observeProjectDiagnostics`, `compareObservedDiagnostics` edit-aware delta), checks disk == program, re-checks the workspace digest, records per-file original/updated hashes and `post_workspace_hash`, applies `evaluateBlock` (`operation-block-policy.ts`: new TS errors block unless `allow_new_errors`), and binds everything with a sha256 `plan_hash`. `OperationKind` is `rename_symbol | replace_symbol_body | scaffold_class` (`operations.ts:53`); a new kind is additive (ADR 0004 precedent).
- **Apply.** `applyOperation` (`operations.ts:1151`) re-verifies plan hash, expiry, blocked state, workspace hash and per-file hashes, then publishes under locks with rollback and receipts. Publication needs `/usr/bin/mv --exchange` (`authenticated-publication.ts`), so apply is Linux-only; off Linux or without `AST_MCP_APPLY_GUARD=allow` the catalog omits it. Prepare, preview and reads work everywhere.
- **Fail-closed idiom.** Closed set of 16 public error codes (`public-errors.ts`), including `INCOMPLETE_EVIDENCE`, `MUTATION_BLOCKED`, `STALE_WORKSPACE`, `CONFLICT`. A new tool likely needs no new code.
- **Git integration today: none.** Only `.git` existence checks (`cli-project-discovery.ts:68`, `doctor-continuation.ts:24`) and a watcher ignore (`project-watcher.ts:8`). The server never reads the index or `MERGE_HEAD` and never spawns git.
- **Constraints.**
  - `docs/contracts.md`: tool names are contract; additions are non-breaking.
  - `docs/roadmap.md` invariant 8: no generic command runner or subprocess pipeline. A fixed-argv read-only git adapter would need an ADR.
  - Invariant 2: explicit `project_root`.
  - The Harness pins 15 tools (apply absent). A new tool ripples into `test/fixtures/tool-inventory.json`, `test/tool-catalog.test.ts`, `test/mcp.integration.test.ts`, `test/batch.test.ts`, README, `skills/structural-code-editing` and the pinned-host gates.
  - Strict TDD; verify = format:check, lint, typecheck, test, build.
- **Trap.** Conflicted TS files stay in the tsconfig program and produce marker diagnostics (TS1185). The before/after delta tolerates a pre-existing baseline, but partial or ordered resolution across files needs explicit tests; one multi-file plan is safer.

## Problem Space

- **States.** Merge, rebase, cherry-pick, revert (`MERGE_HEAD`, `rebase-merge/`, `CHERRY_PICK_HEAD`, `REVERT_HEAD`); stash pop leaves only an unmerged index. Ours/theirs invert under rebase, so sides must be labelled by role (current / incoming). Index stages 1/2/3 give UU, AA, DU/UD, AU/UA, DD; renames across paths.
- **Marker styles.** `merge` (no base), `diff3`, `zdiff3`; `conflict-marker-size`; literal-marker false positives in docs and fixtures.
- **Content.** TS/TSX (compiler gate), Angular templates (partial), JSON/YAML/MD (no compiler), binary (no markers), lockfiles (generated; regeneration means running a package manager, outside the tool surface).
- **Mechanically provable.** Identical sides; one side equal to base (needs base); whitespace/trivia-only confirmed by AST re-parse; set-like unions with unique keys (imports, Angular `imports`/`declarations`/`providers` entries, object properties, enum members, union members); adjacent member additions (DI, decorator and initialization order caveats).
- **Needs judgment.** Same-expression edits, modify/delete, renames, binaries, out-of-program files, and semantic conflicts where git merges cleanly but the compiler fails (a product strength via diagnostics).

## Prior Art

- Git `merge.conflictStyle` `diff3` / `zdiff3` — `zdiff3` trims common leading/trailing lines, a free token cut: https://code.googlesource.com/git/+/master/Documentation/config/merge.adoc. `rerere` replays resolutions textually.
- Mergiraf (tree-sitter merge driver): https://mergiraf.org/, languages https://mergiraf.org/languages.html. Returns the line-based result when clean, keeps markers when suspicious; supports TS/TSX/JS/JSON/HTML/YAML, not `yarn.lock` / `package-lock.json`. Syntax authority only, no type gate — the gap this product fills. A separate binary, so complementary rather than embeddable (invariant 8).
- Agent cost drivers: reading unconflicted regions, rewriting whole files, round trips, no automatic verification. Savings are unmeasured; any claim needs a same-workload A/B.

## Safety Criteria

1. Auto-resolve only what is proven.
2. Compiler gate through the existing delta, plus zero residual markers.
3. Content-bound `hunk_id`; a stale hunk yields `STALE_WORKSPACE`.
4. Prepare / preview / `plan_hash` / `operation_id` chain; prepare never writes.
5. Write only conflicted files, only inside hunk regions (byte-confinement check).
6. Never touch the git index (no `git add`, continue or abort). An unstaged result stays reversible with `git checkout -m -- <path>`.
7. Role-labelled sides.
8. Honest coverage: `markers_only` vs `index_verified`; no markers is not "no conflicts".
9. Lockfiles, generated and binary files are inventory-only with a continuation hint.
10. Rollback is apply's own restore on failure, git afterwards.

## Approaches

|                                                                                                           | Safety                                                      | Agent cost                               | Effort  | Fit                                           | Cross-platform                       |
| --------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | ---------------------------------------- | ------- | --------------------------------------------- | ------------------------------------ |
| A. Read-only inventory and compact hunk views (`ast_get_conflicts`)                                       | Highest                                                     | Large read reduction; agent still writes | Low–Med | Excellent (new read tool)                     | Full                                 |
| B. Structural auto-resolution of proven-safe hunks                                                        | High only with a tiny rule set; each rule is a proof burden | Lowest where it applies                  | High    | Medium (merge engine, overlaps Mergiraf)      | Prepare everywhere, apply Linux-only |
| C. Resolution operation (`resolve_conflicts` kind, per-hunk `current` / `incoming` / `both_*` / `custom`) | High (judgment confined to hunks, hash chain reused)        | Small payload per hunk                   | Medium  | Strong (reuses `createPlan`, locks, receipts) | Prepare everywhere, apply Linux-only |

## Recommendation

A, then C; defer B.

- **Slice 1 (A):** `ast_get_conflicts` for TS/TSX in the tsconfig program — marker parser for `merge` / `diff3` / `zdiff3`, role labels, `hunk_id`, classification `identical` / `whitespace_only` / `needs_judgment`, `coverage` field, out-of-scope inventory, a small measured fixture comparison labelled scenario-specific.
- **Slice 2 (C):** `resolve_conflicts` operation kind with an `ast_resolve_conflicts` prepare tool; choices first, `custom` bounded to the hunk region later; apply stays `ast_apply_operation`.
- **Slice 3 (optional):** set-union suggestions only; automatic only after a fuzz corpus and a real-repo canary on the Angular project.
- Expect chained PRs of roughly 500–800 lines each (forecast, not measured).

## Risks

- A git adapter conflicts with invariant 8 and needs an ADR; filesystem-only detection gives weaker coverage.
- Marker parsing false positives/negatives (literal, nested, CRLF, custom size).
- Marker-less conflicts (modify/delete, binary) are invisible without the index.
- The default style has no base, so base-aware classification needs `diff3`/`zdiff3` or stage-1 blobs.
- Wrong ours/theirs mapping under rebase silently picks the wrong side.
- Remaining markers pollute the compiler baseline; partial resolution is order-sensitive.
- Apply is Linux-only.
- Catalog, inventory and Harness ripples cost more than the code.
- Token savings are unproven.
- Semantic conflicts without textual conflict need `ast_get_diagnostics`.

## Open Questions

1. Filesystem-only detection, or a fixed-argv read-only git adapter under a new ADR? (Recommended: filesystem-only first.)
2. Is inspection only (slice 1) an acceptable MVP, or must guarded writes (slice 2) ship? (Recommended: slice 1 then slice 2 as chained PRs.)
3. Any deterministic auto-resolution in this change, or suggest-only? (Recommended: suggest-only.)
4. File scope: TS/TSX only, or Angular templates and JSON too? (Recommended: TS/TSX first.)

## Ready for Proposal

Yes, once the open questions are answered.
