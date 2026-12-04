# Archive Report: Safe git conflict resolution

**Change**: `2026-12-02-safe-git-conflict-resolution`
**Archived on**: 2026-12-04
**Archived to**: `openspec/changes/archive/2026-12-04-2026-12-02-safe-git-conflict-resolution/`
**Artifact store**: hybrid (OpenSpec files are the source of truth; Engram mirror under `sdd/2026-12-02-safe-git-conflict-resolution/*`)
**Tracker issue**: #588
**Intentional archive override**: none. All implementation tasks are ticked, no CRITICAL issues are open, and no partial archive was requested.

## Final state at close

Everything is merged to `main` as squash commits. This section records the state at close and outranks the intermediate snapshots below.

| Slice | Commit | PR | Scope |
| --- | --- | --- | --- |
| Planning | e097ea6 | #566 | Planning artifacts |
| 1a | fe24402 | #567 | Marker parse and classify |
| 1b | ec9beeb | #570 | `.git` state detection |
| 1b | 3b2ea40 | #571 | Bounded inventory walk |
| 1c | bc08d76 | #573 | Read-only `ast_get_conflicts` |
| 2a | 2ab0c87 | #577 | Hunk resolution and operation seams |
| 2b | 337a2aa | #579 | `resolve_conflicts` prepare and apply |
| 2c | 913559a | #582 | `ast_resolve_conflicts` registration, ADR 0018, docs, canary |
| Fix | 6d029b9 | #583 | Angular resolution when `package.json` is conflicted (#581) |
| Measurement | b4bfbbf | #575 | Token A/B against whole-file reads |
| Docs | 54679e4 | #585 | Changelog reference to the token A/B |

- **Tasks**: 71 of 71 ticked in the archived `tasks.md`, including 3.9 to 3.12 (token A/B, PR #575; changelog reference, PR #585) and 6.13 to 6.14. The apply-progress mirror (Engram #4158) is stale where it says "6.13 OPEN" and "A/B never done". Those statements are superseded.
- **Canary limitation**: the limitation noted on task 6.13 (a conflicted project `package.json` turned off Angular template evidence, issue #581) was fixed by #583. The fix is covered by the test `conflict-resolution-operation.test.ts > template scope > keeps a conflicted template resolvable when package.json is conflicted too`, which passes.
- **Release**: not released yet. The release gate against the real Angular project is still pending.
- **Review mode**: receipt-driven development is off for this clone. There is no `reviewGate` key, so the review gate does not apply and delivery follows ordinary repository policy.

## Verification outcome

Source: `verify-report` (Engram #4172 and the on-disk file `verify-report.md` in this folder, which is the corrected version).

- **Verdict**: PASS WITH WARNINGS. 0 CRITICAL, 2 WARNING, 3 SUGGESTION.
- **Gates**: all exit 0 at verify time (`format:check`, `lint`, `typecheck`, `env -u GIT_EDITOR yarn run test`, `test:mcp`, `test:dsh-adapter`, focused 15-file run).
- **Scenarios**: 71 of 71 COMPLIANT.
- **W2 withdrawn**: the two Angular scenarios first reported PARTIAL were covered by `test/operations-template-typecheck.integration.test.ts > conflict resolution on Angular 20`, which passes. The withdrawal is recorded in the on-disk verify-report.

### Contradiction recorded (not resolved silently)

- Engram #4172 (mirror of `verify-report`, saved 2026-12-04 15:44:25) reports "3 WARNING" and "69 COMPLIANT, 2 PARTIAL". That is the first-pass snapshot.
- The on-disk `verify-report.md` and the orchestrator's launch facts report "2 WARNING", "71 of 71 COMPLIANT", and W2 withdrawn.
- Resolution: the on-disk file and the launch facts are the later and higher-ranked source. This report uses 2 WARNING and 71 of 71. The Engram mirror is stale and should be refreshed or left as history.

### Warnings and suggestions carried forward (state at close)

| Id | Item | State at close |
| --- | --- | --- |
| W1 | Per-task TDD evidence for tasks 1.x to 5.x is narrative only in apply-progress; no per-task table | Open. Tests exist and pass. Protocol artifact incomplete. |
| W3 | Skill bump `structural-code-editing` 4.10.0 to 4.11.0. Predecessor bytes checked only against git release commits | Open. Must be re-checked against the npm tarballs (0.20.0 to 0.21.1) at release time. |
| S1 | Operation-level test that a confinement violation surfaces as `MUTATION_BLOCKED` | Open suggestion. Unit-tested in `resolveHunks`; shared catch exercised through marker-in-custom. |
| S2 | `docs/spikes/conflict-token-ab.md` line 24 reads "Commit: `afa1ff1` plus this change (uncommitted at measurement time)" | Open suggestion. Not reproducible from a final commit as written. |
| S3 | apply-progress mirror says "6.13 OPEN, A/B never done" | Superseded by tasks.md and the merged commits. Mirror refresh is optional. |

Follow-up issues outside this change: #586 and #587 (two intermittent tests, unrelated to this change).

## Specs synced

Delta specs live in `openspec/changes/2026-12-02-safe-git-conflict-resolution/specs/` and were merged into `openspec/specs/` as follows.

| Domain | Action | Details |
| --- | --- | --- |
| `angular-template-type-check` | Updated | 1 requirement added (`Check also runs for conflict-resolution plans`), 0 modified, 0 removed. Appended to the existing `## Requirements` section; all 11 existing requirements preserved (12 after the merge). |
| `declared-tool-contracts` | Updated | 1 requirement added (`New conflict tools re-pin inventory per slice`), 0 modified, 0 removed. Appended to the existing `## Requirements` section; all 11 existing requirements preserved (12 after the merge). |
| `git-conflict-inventory` | Created | New capability, 9 requirements. Full spec copied mechanically. |
| `git-conflict-resolution` | Created | New capability, 10 requirements. Full spec copied mechanically. |

No `MODIFIED`, `RENAMED`, or `REMOVED` sections exist in any delta, so no destructive merge was needed.

## Observation IDs (traceability)

| Artifact | Engram observation | Topic key | Read status |
| --- | --- | --- | --- |
| proposal | #4153 | `sdd/2026-12-02-safe-git-conflict-resolution/proposal` | Read in full |
| spec | #4154 | `sdd/2026-12-02-safe-git-conflict-resolution/spec` | Read in full |
| design | #4155 | `sdd/2026-12-02-safe-git-conflict-resolution/design` | Read in full |
| tasks | #4157 | `sdd/2026-12-02-safe-git-conflict-resolution/tasks` | Read in full. Its "6.13 open" progress note is superseded (see above). |
| verify-report | #4172 | `sdd/2026-12-02-safe-git-conflict-resolution/verify-report` | Read in full. Stale first-pass counts (see contradiction above). |
| apply-progress | #4158 | `sdd/2026-12-02-safe-git-conflict-resolution/apply-progress` | Located; not used as a source. Its stale claims are superseded by tasks.md and the merged commits. |
| PR 2a progress note | #4165 | `sdd/2026-12-02-safe-git-conflict-resolution/apply-progress-2a` | Located; historical PR-open note only. |

The on-disk folder is the source of truth. Tasks were verified against the file: 71 checked, 0 unchecked.

## Filesystem operations and readback

1. **Spec merges** (append-only, shell): the appended block of each delta was read back against the delta body. The original prefix of each main spec was checked against a pre-merge snapshot.
2. **New capability copies** (`cp`): `diff -r` between the delta and the main spec.
3. **Folder move** (`git add` of the untracked `verify-report.md`, then `git mv`): the source directory no longer exists. `diff -r` between the pre-move snapshot and the archived folder is empty.

Verbatim readback output for the spec merges and copies (all exit 0, empty diffs):

```
diff of appended angular-template-type-check block vs delta lines 5..43: (no output, exit 0)
diff of appended declared-tool-contracts block vs delta lines 5..37: (no output, exit 0)
diff -r git-conflict-inventory: (no output, exit 0)
diff -r git-conflict-resolution: (no output, exit 0)
```

Verbatim readback for the folder move:

```
diff -r <pre-move snapshot of openspec/changes/2026-12-02-safe-git-conflict-resolution> openspec/changes/archive/2026-12-04-2026-12-02-safe-git-conflict-resolution: (no output, exit 0)
```

The archived folder contains `design.md`, `explore.md`, `proposal.md`, `tasks.md`, `specs/` (4 delta specs), and `verify-report.md`. The archive-report is additive and excluded from the comparison.

## Old-path references

`rg -l 'openspec/changes/2026-12-02-safe-git-conflict-resolution' --glob '!openspec/changes/archive/**' .` returned no matches. No reference to the old path is broken.

## Risks and open items

- W1, W3, S1, S2 (see the table above) remain open after archive. None blocks archive.
- W3 must be re-checked against the npm tarballs before or at the release gate.
- The release gate against the real Angular project is pending.
- The Engram #4172 mirror has stale counts. It should be refreshed or treated as history.
