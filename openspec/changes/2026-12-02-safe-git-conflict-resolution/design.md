# Design: Safe git conflict resolution

## Technical Approach

This design follows the proposal: exploration approach A, then C, filesystem-only and suggest-only.

There are three layers, each with one owner:

1. **`git-conflict-markers.ts`**: a pure, deep module. It parses text into hunks, classifies them, and resolves choices into new text with self-verification. It does no I/O.
2. **`git-conflict-inventory.ts`** and **`git-conflict-state.ts`**: filesystem adapters. They walk the project, read bounded bytes, classify file types, and read the `.git` state files. They never spawn git, and they never open `.git/index`.
3. **`conflict-resolution-operation.ts`**: the operation layer. It runs the `resolve_conflicts` kind through the existing `createPlan` (`operations.ts:479`), which needs two small additive seams.

`ast_get_conflicts` is a read tool. `ast_resolve_conflicts` is a prepare tool. Apply stays `ast_apply_operation`.

Grounding facts:

- **JSON is outside the snapshot.** The workspace snapshot covers program sources, the tsconfig chain and `listTemplateFiles` (`workspace.ts:104-160`). `planAuxiliaryFiles` refuses any file outside it (`operations.ts:421`). So a non-program JSON file such as `package.json` cannot enter a plan today.
- **Templates only get checked by rename.** The template check runs only for `rename_symbol` with auxiliary files (`operations.ts:634`).
- **Shared schema changes ripple.** `PreparedOperationOutputSchema.kind` is shared by three tool contracts (`operation-schema.ts:17`). Editing it would drift all three.
- **The TS scanner skips the incoming side.** It treats `=======` through `>>>>>>>` as trivia, so a conflicted program file parses its *current* side and emits TS1185.

## Architecture Decisions

| Decision | Choice | Rejected (why) |
| --- | --- | --- |
| Pure module interface | `git-conflict-markers.ts` exports three functions: `parseConflicts(text, file)`, `classifyHunk(text, hunk, syntax)` and `resolveHunks(text, hunks, picks)`. `resolveHunks` verifies its own result (see confinement) and throws a typed `ConflictResolutionError`. | One `ConflictFile` class with many methods (shallow, stateful). Putting the parsing in the inventory (I/O mixed into the logic, so it cannot be tested on strings alone). |
| Marker grammar | Every marker is a line starting at column 0. The opener is exactly N `<` (N ≥ 7, taken from the opener), followed by a space or EOL. Then comes an optional N `\|` base section, then N `=`, then N `>`, all of size N. Lines with markers of another size are content. A stray `=======` or `>>>>>>>` outside a hunk is ignored (setext headings). An unclosed or nested opener makes the file `malformed` with a line number. `merge`, `diff3` and `zdiff3` share this grammar. | Reading `conflict-marker-size` from `.gitattributes` (more I/O, and inference from the opener is exact). Lenient recovery from malformed text (guesses). |
| Offsets and encoding | Parsing runs on the decoded string (UTF-8 fatal, BOM stripped, the same as `decodeSource`), with UTF-16 code-unit offsets. Each hunk records its own EOL from the opener line. The side bytes are kept verbatim, CRLF included. | Byte offsets (they diverge from `AuxiliaryEdit` string offsets). Normalizing EOLs (that rewrites bytes outside the hunks). |
| `hunk_id` | `hex16(sha256("ast-conflict-v1\0" + posixRelPath + "\0" + k + "\0" + utf8(hunkText)))`. `hunkText` runs from the opener through the closer, markers included. `k` counts earlier identical hunks in the same file. The id is content-bound, so edits elsewhere in the file do not stale it. An id that is not found means `STALE_WORKSPACE`. | An ordinal (it shifts when earlier hunks are resolved by hand). A byte offset (it shifts on any edit above). A full 64-hex id (tokens). |
| Roles | Roles come from **marker position**, never from the state files. The first section is always `current` (HEAD at conflict time), the second is always `incoming`. The state files add only a fixed enum of role *meanings* (`roles.current`, `roles.incoming`), so the positional labels cannot invert under rebase. Under rebase, `current` is the upstream/onto side (`rebase_onto`), **not** the user's commit; the user's commit being replayed is `incoming` (`replayed_commit`). When `operation` is `ambiguous`, `none_detected` or `no_repository`, both meanings are `unverified` while the positional `current`/`incoming` labels remain. | Mapping ours/theirs from the state files (the inversion bug the proposal names). |
| State detection | Each fixed state marker is probed independently: `rebase-merge/` (rebase), `rebase-apply/` (`rebasing` gives rebase, `applying` gives am), `MERGE_HEAD` (merge), `CHERRY_PICK_HEAD` (cherry_pick), `REVERT_HEAD` (revert). Exactly one present gives that operation. **No precedence guessing**: more than one present, or `rebase-apply/` with neither `rebasing` nor `applying`, gives `operation: "ambiguous"` with meanings `unverified`. None present gives `none_detected`. `.git` is found by walking up from `project_root`. A `.git` *file* (`gitdir: …`, relative or absolute) is followed once, so worktree state is read per worktree. Only fixed names are read, each capped at 4 KiB. With no `.git`, the state is `no_repository`. | A precedence order across state files (it guesses the operation, and a wrong guess yields wrong meanings). Reading `MERGE_MSG` conflict lists (affected by cleanup config, so only a hint). Reading the index, which would give `index_verified` coverage (out of scope). |
| Detection scope | A bounded walk of `project_root`. It skips symlinks and `.git`, `node_modules` and `.yarn`. Limits: ≤ 50 000 entries, files ≤ 4 MiB. A file with a NUL byte in its first 8000 bytes is binary: it is listed as class `binary` (inventory-only, no content returned) only when its bytes contain a marker opener prefix (`<<<<<<<` at a line start); otherwise it is skipped. Only text files containing an opener prefix are parsed. Hitting a limit sets `scan.truncated`. | Scanning program files only, which misses `package.json`, lockfiles and excluded specs. Silently skipping all binaries (a binary with literal markers would vanish from the inventory). |
| File classes | `class` ∈ `typescript \| template \| json \| lockfile \| generated \| project_config \| binary \| unsupported`. The first matching rule wins. **Inventory-only** (listed with `resolvable: false`, a `reason`, a continuation `hint`, and no hunks shown): `lockfile` (fixed names), `generated` (`dist/`, `build/`, `out/`, `coverage/`, `*.min.*`, `*.map`), `project_config` (the tsconfig chain), `binary`, `unsupported` (YAML, Markdown and any other type; reason `unsupported_type`), plus any text file that is non-UTF-8 (reason `non_utf8`) or malformed (reason `malformed`, with `malformed{line, reason}`). **Hunks shown**: program `.ts`/`.tsx` (`typescript`, gate `typescript_diagnostics`), a template in `listTemplateFiles` (`template`, gate `angular_template_check`), any other `.json` (`json`, gate `json_parse`). A `typescript` file outside the program (reason `outside_program`) or a `template` outside the template evidence (reason `outside_template_evidence`) shows hunks but is `resolvable: false`. `project_config` is inventory-only on purpose: tsconfig files are JSONC (comments, trailing commas), so the strict JSON gate would reject valid results, and editing them changes the program the TS gate depends on, so the delta would compare two different programs. Every other `.json` gets the parse gate. | Showing hunks for lockfiles (token noise, and the right fix is regeneration). A JSONC-tolerant gate for tsconfig (weaker, and the program-change problem remains). |
| No project / project load failure | A missing `project_root`, or a root that is not a project, is an error (`INVALID_INPUT` or `PROJECT_NOT_FOUND`, as the existing tools do). A project that is found but fails to load gives a best-effort inventory: `typescript`/`template` files show hunks with `resolvable: false` and reason `project_unavailable`; JSON and inventory-only classes are unaffected. | Failing the whole read when the program cannot load (the agent loses the hunk view exactly when it is needed). |
| Classification (suggest-only) | `classification` ∈ `identical \| whitespace_only \| one_side_equals_base \| needs_judgment`. `identical`: the sides are byte-equal (`suggestion: "current"`). `whitespace_only`: the TS-scanner token sequences are equal, only for TS and JSON (`suggestion: null`). HTML never gets this, because whitespace can matter. `one_side_equals_base`: a base exists and one side equals it, so `suggestion` is the other (changed) side. Everything else is `needs_judgment` (`suggestion: null`). The output carries `suggestion: ConflictChoice \| null`. Nothing is applied automatically. | Normalized-whitespace comparison (wrong inside string literals). Set-union merging (deferred). |
| `ast_get_conflicts` shape | Default page size is 20 hunks (`createPaginationInputSchema(20)`) over a flattened `(file, line)` order. The page reports `total_hunks`, `remaining`, `has_more` and `next_offset`, so a capped result states how many hunks are left. `context_lines` defaults to 2 (0–20). `max_side_lines` defaults to 40 (1–400), and a side over 8 KiB is cut with `omitted_lines`. `inventory_hash` (over paths, classes, hunk ids and scan bounds) lets the agent detect drift between pages. Every result carries `coverage: "markers_only"` and `limitations`. The output is JSON only. The tool is `compatibility: "optional"` with `batch: "read"`. | Opaque cursors (no precedent; the repo uses offsets). TOON (nested text gains little). `required` (that would change the pinned host set in `agent-targets.ts:91`). |
| Choice payload | `{hunk_id, choice}`, with `text` only for `custom` (≤ 64 KiB each, ≤ 1 MiB total, ≤ 2000 resolutions). Picking a side re-uses the full side from disk even when the view truncated it, which is the token win. Custom EOLs are normalized to the hunk's EOL and end with one EOL. Custom text with any marker-like line (`<`, `\|`, `=` or `>` repeated at least the hunk's marker size, at column 0) is rejected. A resolution targeting an inventory-only or `resolvable: false` file is `INVALID_INPUT`. | Sending replacement text for every hunk (the cost the proposal is cutting). Rejecting only a full marker block in custom text (a lone marker line still corrupts the file). |
| Edit routing | A file that is a program source file is replaced through `project.createSourceFile(path, text, {overwrite:true})`, so the TS delta sees it. Every other file (templates, non-program JSON) goes through `auxiliaryEdits`, one whole-region edit per hunk, with `expectedHash` set to the bytes hash read inside the lock. | ts-morph `replaceText` (its manipulation guard throws on inserted syntax errors, which would become INTERNAL_ERROR instead of a blocked plan). Editing all files through `auxiliaryEdits` (the TS delta would never see TS edits). |
| Files outside the snapshot | New `PlanOptions.pinFiles(context, rc)`. It runs inside the project lock **before** `workspaceBefore`, and its result is merged into the before, comparison and after snapshots. `currentWorkspaceHash` (`operations.ts:1105`) adds the current hash of every non-created planned file that is missing from the snapshot. For the existing kinds that set is empty, so their behavior and hashes do not change. `resolve_conflicts` pins its conflicted non-program JSON files. | Dropping the "missing from snapshot" check for this kind (`post_workspace_hash` replay recovery would then disagree with apply). Adding all JSON to the global snapshot (changes every plan's `workspace_hash`). |
| Single walk | `pinFiles` runs the full inventory once inside the lock and caches it in the prepare closure. `mutate` re-derives the hunks from the program text (TS) or from the bytes it reads (aux files), and `planAuxiliaryFiles` re-verifies the hashes. | Walking before the lock and again inside it (twice the I/O, plus a race). |
| Residual markers in other files | **One multi-file plan with workspace-wide complete coverage.** Every hunk in every resolvable conflicted file in the workspace (not only the files the request names) must have a resolution; otherwise prepare throws `MUTATION_BLOCKED` naming the unresolved hunks, and no partial plan exists. A malformed conflicted program file refuses the plan. If unresolved program files were left behind, their broken exports would degrade the resolved files' imports to `any` and **hide** new errors (under-blocking). There is also an apply-order problem: any apply changes `workspace_hash`, so every other prepared per-file plan goes stale. | Per-file plans (they hide errors, add N round trips, and go stale against each other). Partial plans with a warning (same masking problem). |
| Byte confinement | `resolveHunks` builds the new text by splicing, then checks it independently. Every gap between hunks in the original must equal the matching segment of the result. No replacement may contain a marker-like line of size ≥ the hunk's marker size (which is always ≥ 7). Re-parsing the result must give `clean`. A failure throws `confinement_violation`, `marker_in_replacement` or `residual_conflict`, which prepare maps to `MUTATION_BLOCKED`; no plan exists. A test also asserts that `affected_files` equals the resolved set. | Trusting the splice without checking it. Checking only for residual markers (that misses writes outside the hunks). |
| Gates per type | **Throw vs blocked**: confinement, residual-marker and JSON gate failures throw `MUTATION_BLOCKED` and no plan exists; only the TS new-error delta (and the opt-in template block) yields a blocked plan, as today. **TS**: the existing edit-aware delta and `evaluateBlock`, unchanged; new errors give a blocked plan unless `allow_new_errors`. **Templates**: `PlanMutation` gains `templateScope` (edited templates plus the external templates of components in edited TS files). The check runs when it is non-empty, and the rename rule is kept as is. The check is advisory unless `block_on_template_errors` is set, as for rename. Inline templates get only the TS delta, and the report says so. **JSON**: strict `JSON.parse`, plus no duplicate keys per object (via `ts.parseJsonText`). A failure throws MUTATION_BLOCKED before any plan exists. The strength is reported as `syntax_only`. | Blocking on an incomplete template check (the existing policy forbids that). Letting `allow_new_errors` waive a JSON parse failure (an unparsable manifest is never worth applying). |
| Plan hash | **No version bump.** `kind: "resolve_conflicts"` is already part of the hashed JSON. A plan with template edits hashes as v3 and one without as v2, which is the existing rule. The per-file report is derived from hashed content and returned beside the operation (the scaffold precedent: `outline` and `pendingMethods` are not hashed). The persisted kind enum gains the value, and an older binary rejects such a plan on import (fail-closed). | v4 hashing hunk ids and choices (they are fully determined by `updated_hash`, so apply cannot verify anything more). |
| Output schema | `ResolveConflictsOutputSchema = PreparedOperationOutputSchema.extend({kind: z.literal("resolve_conflicts"), template_diagnostics: optional, resolution})`. The shared enum is untouched. Only the `apply_operation` output enum grows. | Editing the shared enum (three contracts would drift). |
| ADR | `docs/adr/0018-filesystem-only-conflict-resolution.md` records: markers-only coverage, no git subprocess (invariant 8 kept), pinned files outside the snapshot, and complete coverage. | Leaving these only in the SDD artifacts. |

## Data Flow

    ast_get_conflicts ─→ withProject (best-effort) ─→ collectConflictInventory
        walk(bounded) ─→ read ≤4MiB ─→ parseConflicts ─→ classifyHunk ─→ classify file
        readRepositoryState(.git, fixed names) ─────────────────────────┘
        ─→ page(hunks) + files + repository + coverage:"markers_only"

    ast_resolve_conflicts ─→ prepareResolveConflicts ─→ createPlan(kind="resolve_conflicts")
        [lock] pinFiles: inventory (once) ─→ snapshot ∪ pinned JSON
        mutate: ids → picks → resolveHunks (confined, marker-free, clean)
                program file → createSourceFile(overwrite) │ other → auxiliaryEdits(expectedHash)
                JSON gate (throws) ; templateScope
        TS delta ─→ template check (scope) ─→ evaluateBlock ─→ planHashFor v2|v3
        ─→ {operation, resolution report}  ──→ ast_apply_operation (unchanged, Linux)

## File Changes

| File | Action | Description |
| --- | --- | --- |
| `src/services/git-conflict-markers.ts` | Create | Pure parse, classify and resolve with self-verification |
| `src/services/git-conflict-state.ts` | Create | `.git` discovery (dir or `gitdir:` file), state enum and role meanings |
| `src/services/git-conflict-inventory.ts` | Create | Bounded walk, file classes, inventory hash |
| `src/services/conflict-resolution-operation.ts` | Create | `prepareResolveConflicts`: coverage, picks, routing, JSON gate, report |
| `src/services/operations.ts` | Modify | `OperationKind` value, `PlanOptions.pinFiles`, `PlanMutation.templateScope`, `templateCheckInput(paths)`, `currentWorkspaceHash` pinned files |
| `src/services/angular-templates.ts` | Modify | `templatesOwnedBy(files, context)` helper |
| `src/services/operation-plan-file.ts`, `src/tools/apply_operation.ts` | Modify | Kind enum |
| `src/tools/get_conflicts.ts`, `src/tools/resolve_conflicts.ts`, `src/tools/operation-schema.ts`, `src/tools/catalog.ts` | Create/Modify | Tools, output schema, registration |
| `test/fixtures/conflicts/**`, `scripts/generate-conflict-fixtures.mjs` | Create | Committed goldens and their generator |
| `test/fixtures/{tool-inventory,declared-tool-contracts}.json`, `test/{tool-catalog,mcp.integration,batch,agent-targets,declared-tool-contracts}.test.ts`, `scripts/{registry-consumer-smoke,canary-local-mcp,mcp-smoke}.mjs` | Modify | Catalog and Harness ripple |
| `README.md`, `CHANGELOG.md`, `skills/structural-code-editing/**`, `docs/adr/0018-…md`, specs | Modify/Create | Docs |

## Interfaces / Contracts

```ts
export type ConflictChoice =
  "current" | "incoming" | "both_current_first" | "both_incoming_first" | "custom";
export interface ConflictHunk {
  readonly id: string; readonly start: number; readonly end: number;
  readonly lineStart: number; readonly lineEnd: number;
  readonly markerSize: number; readonly eol: "\n" | "\r\n";
  readonly current: Side; readonly base?: Side; readonly incoming: Side; // Side = {start,end,label}
}
export type ConflictParse =
  | { status: "clean" }
  | { status: "conflicted"; hunks: readonly ConflictHunk[] }
  | { status: "malformed"; line: number; reason: "unclosed" | "nested" | "missing_separator" };
export type RepositoryOperation =
  "merge" | "rebase" | "am" | "cherry_pick" | "revert" | "ambiguous" | "none_detected" | "no_repository";
// roles (meanings only; positional current/incoming labels always present):
//   current:  "branch_head" (merge) | "rebase_onto" (rebase) | "head" (am, cherry_pick, revert) | "unverified"
//   incoming: "merged_branch" | "replayed_commit" | "applied_patch" | "picked_commit" |
//             "reverted_commit_inverse" | "unverified"
// "unverified" for both when operation is ambiguous | none_detected | no_repository.
```

Wire hunk shape: `{hunk_id, file, line_start, line_end, style:"merge"|"diff3", labels{current,base?,incoming} (≤80 chars, sanitized), current|base?|incoming:{text, lines, omitted_lines}, context_before, context_after, classification, suggestion}`. A `zdiff3` hunk is reported explicitly as `style: "diff3"`: its bytes have the same grammar as `diff3` (git only hoists common lines outside the markers), so no deterministic signal tells them apart, and a `zdiff3` value could not be emitted honestly. Tool descriptions state this. The file shape is `{file, class, resolvable, gate|null, strength|null, reason?, hint?, malformed?{line, reason}, hunk_count}` (≤ 500 files, otherwise `files_truncated`). `hint` is a fixed continuation text for every `resolvable: false` file (for example, lockfile: resolve manually or regenerate with the package manager outside this server). The output also carries `repository{operation, roles}`, `coverage: "markers_only"`, `limitations: ["modify_delete_conflicts_not_detected", "binary_conflicts_without_markers_not_detected", "conflicts_without_markers_not_detected"]`, `inventory_hash`, `page{offset, limit, total_hunks, remaining, has_more, next_offset}` and `scan{files_scanned, truncated, truncated_reason?, excluded_directories}`. The resolve report is `resolution.files[]: {file, hunks_resolved, checks: [{gate, strength}]}` with `gate` ∈ `typescript_diagnostics|angular_template_check|json_parse|byte_confinement` and `strength` ∈ `compiler|advisory|syntax_only|structural` (TS→compiler, template→advisory, JSON→syntax_only, confinement→structural).

Input schemas (both `additionalProperties: false`, nested objects included):

```ts
// ast_get_conflicts
{ project_root: string; offset?: int>=0; limit?: int 1..100 (default 20);
  context_lines?: int 0..20 (default 2); max_side_lines?: int 1..400 (default 40) }
// ast_resolve_conflicts
{ project_root: string;
  resolutions: Array<{ hunk_id: string /* 16 hex */; choice: ConflictChoice; text?: string /* custom only, ≤ 64 KiB */ }>
    /* 1..2000 items, ≤ 1 MiB total text */;
  allow_new_errors?: boolean /* default false */;
  block_on_template_errors?: boolean /* default false */ }
```

Error mapping (closed set, no new codes). This table is identical in the `git-conflict-resolution` spec:

| Condition | Code |
| --- | --- |
| Missing `project_root`, or a root that is not a project (both tools) | INVALID_INPUT or PROJECT_NOT_FOUND (existing) |
| Unknown or no-longer-matching `hunk_id` | STALE_WORKSPACE |
| Malformed request: duplicate `hunk_id`, `text` without `custom`, `custom` without `text`, size limits, a resolution targeting an inventory-only or `resolvable: false` file | INVALID_INPUT |
| Missing coverage (any hunk of any resolvable conflicted file has no resolution), a malformed conflicted program file in the workspace, confinement violation, marker in replacement or residual marker, JSON gate failure | MUTATION_BLOCKED (thrown at prepare; no plan exists) |
| New TypeScript errors without `allow_new_errors`, or a worsened template delta with `block_on_template_errors` | Blocked plan with `block_reason` (existing behavior) |
| Truncated walk at prepare (coverage unprovable) | INCOMPLETE_EVIDENCE |
| No conflicts at prepare | NOT_FOUND |
| Plan stale at apply (file or workspace drift) | CONFLICT (existing) |

The read tool returns an empty list for zero hunks. It never treats that as "no conflicts".

## Testing Strategy (strict TDD, RED first)

| Layer | What | Approach |
| --- | --- | --- |
| Unit (pure) | Grammar: three styles, sizes 7 and 9, CRLF, BOM, EOF, empty sides, stray `=======`, unclosed and nested openers. Id stability and the `k` disambiguation. Classification. Each choice. Confinement, marker and residual errors | Committed golden texts. `git-conflict-markers.test.ts` |
| Unit (state) | Every state, several state files giving `ambiguous` with `unverified` meanings, `rebase-apply/` without `rebasing`/`applying`, worktree `gitdir:` (relative and absolute), missing `.git`, oversized files | Synthesized `.git` trees in temp dirs |
| Provenance | The goldens match real git output | `generate-conflict-fixtures.mjs` with pinned env (`GIT_CONFIG_NOSYSTEM=1`, temp `HOME`, fixed identity and dates, `-c merge.conflictStyle=…`). The test regenerates into temp and byte-compares. It skips with a reported reason when git is absent or older than 2.35 (zdiff3) |
| Integration (inventory) | File classes, the project-load fallback, walk limits, inventory hash, pagination | `createProjectFixture` plus goldens |
| Integration (operation) | Completeness refusal. A masked-error case: the plan refuses when another conflicted program file remains. Stale id. Program vs aux routing. Pinned JSON drift gives CONFLICT at apply. Invalid or duplicate-key JSON throws MUTATION_BLOCKED with no plan. A TS syntax-error resolution gives a blocked plan, not a throw. Targeting an inventory-only file gives INVALID_INPUT; an unknown id gives STALE_WORKSPACE. Template scope on the Angular matrix (v20). v2/v3 hash goldens unchanged for the existing kinds. `.git` tree hash unchanged after prepare and apply | Linux apply tests behind the existing guard |
| Contract | The new tools' declarations, unchanged pins for the three existing prepare tools, the apply enum | Existing contract and inventory tests |

## Threat Matrix

| Boundary | Applicability | Design response | Planned RED tests |
| --- | --- | --- | --- |
| Documentation-like paths | Applicable (classification only, never executed) | `README.md`, `*.mdx`, YAML, `requirements.txt` and `README.sh` with well-formed blocks: class `unsupported`, inventory-only (`resolvable:false`, reason `unsupported_type`, `hint`, no hunks shown) | One test per class |
| Git repository selection | Applicable (read-only discovery) | Walk up from `project_root`. A `.git` file is followed once, and only fixed names are read. No `-C`, no subprocess | Nested project, worktree with relative and absolute `gitdir:`, no repository |
| Commit state | Applicable (never touched) | `.git/index` is never opened. Writes go only to worktree files | `.git` tree hash identical after prepare and apply, with a staged entry present and with an empty index |
| Push state | N/A: no push | — | — |
| PR commands | N/A: no PR automation | — | — |

## Migration / Rollout

The change is additive and ships as two slices of chained PRs to main. The forecasts below exclude the generated goldens:

| PR | Content | Est. lines |
| --- | --- | --- |
| 1a | Pure markers module (parse, classify), goldens, generator, provenance test. Not wired | ~520 |
| 1b | State and inventory adapters and their tests. Not wired | ~480 |
| 1c | `ast_get_conflicts`, catalog (optional), pins, catalog and Harness tests, README stub | ~480 |
| 2a | `resolveHunks`, JSON gate, the `pinFiles`, `templateScope` and `currentWorkspaceHash` seams, hash-unchanged goldens. No contract change | ~520 |
| 2b | `prepareResolveConflicts`, kind enums, operation and apply integration tests | ~620 |
| 2c | `ast_resolve_conflicts`, output schema, pins, ADR 0018, skill, CHANGELOG, specs | ~600 |

As single PRs, slice 1 (~1.4k) and slice 2 (~1.7k) both exceed the 800-line budget, so each slice is split. Rollback is reverting the PRs in reverse order. Resolved files stay unstaged and can be restored with `git checkout -m -- <path>`.

## Open Questions

- [ ] Should a later change allow partial plans when no conflicted *program* file would be left (templates and JSON only)? This design forbids partial plans.
- [ ] `templatesOwnedBy` reads the current side of a conflicted component. A `templateUrl` that exists only on the incoming side is reported `outside_template_evidence`. Is that acceptable for v1?
- [ ] Scope note for the user: `project_config` (the tsconfig chain) stays inventory-only in v1 (JSONC would fail the strict JSON gate, and editing it changes the program the TS gate depends on). Is manual resolution of tsconfig conflicts acceptable for v1?
- [ ] Is the token-savings A/B scenario (success criterion) delivered in PR 1c or PR 2c? No savings are claimed until it exists.
