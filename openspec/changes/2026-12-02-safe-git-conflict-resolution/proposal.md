# Proposal: Safe git conflict resolution

Exploration: `explore.md` / Engram `sdd/2026-12-02-safe-git-conflict-resolution/explore`.

## Intent

Agents resolve conflicts by reading whole files, rewriting them, and guessing ours/theirs under rebase, with no verification. The server should show only the conflicted hunks, labelled by role, and accept per-hunk choices through the existing hash-bound, compiler-gated plan.

## Scope

### In Scope

- Filesystem-only detection: markers (`merge`, `diff3`, `zdiff3`, custom size, CRLF) plus `.git` state (`MERGE_HEAD`, `rebase-merge/`, `rebase-apply/`, `CHERRY_PICK_HEAD`, `REVERT_HEAD`).
- Honest `coverage: markers_only`. The result states that modify/delete and binary conflicts can be missed.
- Role-labelled sides (`current`/`incoming`, also correct under rebase) and content-bound `hunk_id`s.
- Suggest-only classification (`identical`, `whitespace_only`, `one_side_equals_base` when a base exists, `needs_judgment`).
- Supported files: TS/TSX, Angular `.html` templates, JSON. Lockfiles, binaries and generated files are listed only, with a continuation hint.
- Per-hunk resolution plan; apply goes through `ast_apply_operation`.
- Gates: TS diagnostic delta; Angular template check (weaker, reported as such); JSON parse only (no semantic check, stated); zero residual markers; writes only inside hunk regions.

### Out of Scope

- Git subprocess or adapter, any ADR exception to invariant 8, `index_verified` coverage.
- Automatic resolution, set-union merging, rerere.
- Index writes (`add`/`continue`/`abort`), lockfile regeneration, YAML/MD.

## Capabilities

### New Capabilities

- `git-conflict-inventory`: `ast_get_conflicts`: detection, hunks, roles, classification, coverage.
- `git-conflict-resolution`: `ast_resolve_conflicts` prepare tool and the `resolve_conflicts` operation kind.

### Modified Capabilities

- `angular-template-type-check`: also runs for conflict-resolution plans.
- `declared-tool-contracts`: tool inventory and contract baselines are re-pinned.

## Approach

Exploration approaches A then C, delivered as chained PRs:

| PR  | Scope                                                                      |
| --- | -------------------------------------------------------------------------- |
| 1   | Read-only `ast_get_conflicts`, plus catalog/Harness ripple                 |
| 2   | `resolve_conflicts` kind through `createPlan`, plus catalog/Harness ripple |

Choices per hunk: `current`, `incoming`, `both_current_first`, `both_incoming_first`, `custom` (limited to the hunk region). All conflicted files go in one multi-file plan, so leftover markers do not distort the baseline.

## Affected Areas

| Area                                                                                                                                              | Impact                            |
| ------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| `src/services/git-conflict-{markers,state,inventory}.ts`, `src/services/conflict-resolution-operation.ts`, `src/tools/{get,resolve}_conflicts.ts` | New                               |
| `src/services/operations.ts`, `angular-templates.ts`, `operation-plan-file.ts`, `src/tools/{apply_operation,operation-schema,catalog}.ts`         | Modified (block policy unchanged) |
| `test/fixtures/tool-inventory.json`, catalog/MCP/batch tests, README, `skills/structural-code-editing`                                            | Modified (known cost)             |

## Risks

| Risk                                                  | Likelihood | Mitigation                                                                                                                  |
| ----------------------------------------------------- | ---------- | --------------------------------------------------------------------------------------------------------------------------- |
| Literal markers in docs or fixtures (false positives) | Med        | Strict marker grammar, inventory reports parse failures                                                                     |
| Marker-less conflicts missed                          | High       | `markers_only` coverage stated in every result                                                                              |
| Wrong side labels under rebase                        | Med        | Role labels come from marker position; state files only add meanings, reported `unverified` when ambiguous; rebase fixtures |
| Catalog and Harness ripple costs more than the code   | High       | Budgeted per PR                                                                                                             |
| Apply is Linux-only                                   | Known      | Prepare and preview work everywhere                                                                                         |

## Rollback Plan

Revert PR 2, then PR 1. The tools and the kind are additive. Resolved files stay unstaged and can be restored with `git checkout -m -- <path>`.

## Success Criteria

- [ ] Fixtures for merge, rebase, cherry-pick and revert, in all three styles, give correct roles and hunks.
- [ ] A stale hunk returns `STALE_WORKSPACE`. Writes outside hunks or leftover markers are refused.
- [ ] Each file type reports its gate strength honestly.
- [ ] The git index is never modified.
- [ ] Token-savings claims appear only with a measured, scenario-labelled A/B.

## Proposal question round

The executor ran in auto mode, so no questions were asked. Assumptions to review:

1. The users are agents in the middle of a merge or rebase on TS/Angular repos.
2. Honest coverage matters more than detecting every conflict.
3. Angular templates use the template evidence the project already has. Templates outside it show hunks but are not resolvable.
