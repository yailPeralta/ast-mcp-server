# Git Conflict Inventory Specification

## Purpose

`ast_get_conflicts` is a read-only tool that finds git conflict markers by filesystem inspection, shows only the conflicted hunks labelled by role, and states honestly what it cannot see. It never spawns git, never reads or writes the git index, and never writes any file. Error codes come from the existing closed public set.

## Requirements

### Requirement: Read-only filesystem detection

The tool MUST accept an explicit `project_root`, MUST detect conflicts only from file contents and `.git` state files (`MERGE_HEAD`, `rebase-merge/`, `rebase-apply/`, `CHERRY_PICK_HEAD`, `REVERT_HEAD`), MUST NOT spawn a subprocess, and MUST NOT read or modify the git index or any file. Every result MUST carry `coverage: "markers_only"` and a `limitations` array stating that modify/delete conflicts, binary conflicts without markers, and other conflicts without markers can be missed (`modify_delete_conflicts_not_detected`, `binary_conflicts_without_markers_not_detected`, `conflicts_without_markers_not_detected`). No markers MUST NOT be reported as "no conflicts".

#### Scenario: Clean tree

- GIVEN a project with no markers and no state files
- WHEN `ast_get_conflicts` runs
- THEN the hunk list is empty, `coverage` is `markers_only` and `limitations` is present

#### Scenario: No side effects

- GIVEN a conflicted workspace
- WHEN the tool runs
- THEN the workspace hash, `.git/index` bytes and `.git` state files are byte-identical afterwards and no subprocess was spawned

#### Scenario: Missing project root

- GIVEN `project_root` is absent or not a project
- WHEN the tool runs
- THEN it returns `INVALID_INPUT` or `PROJECT_NOT_FOUND`, as the existing tools do

#### Scenario: Project fails to load

- GIVEN a project that is found but whose program fails to load
- WHEN the tool runs
- THEN it returns a best-effort inventory where `typescript` and `template` files show hunks with `resolvable: false` and reason `project_unavailable`, and `json` and inventory-only files are reported as usual

### Requirement: Marker grammar

A hunk MUST be a well-formed sequence of start (`<<<<<<<`), optional base (`|||||||`), separator (`=======`) and end (`>>>>>>>`) lines, all of the same marker size, each at column 0 and followed by a space and a label or by end of line. The parser MUST support `merge` (no base), `diff3` and `zdiff3` styles, any marker size of 7 or more (`conflict-marker-size`), LF and CRLF line endings (CRLF preserved in reported text). Each hunk MUST report `style` as `merge` or `diff3`; a `zdiff3` hunk MUST be reported explicitly as `diff3`, because its bytes share the `diff3` grammar and cannot be told apart deterministically.

#### Scenario: diff3 hunk

- GIVEN a file with a `|||||||` base section
- WHEN parsed
- THEN the hunk reports style `diff3` and separate `current`, `base` and `incoming` texts

#### Scenario: Custom marker size and CRLF

- GIVEN a file using 9-character markers and CRLF line endings
- WHEN parsed
- THEN the hunk is found, line endings are preserved, and 7-character lines inside it are content, not markers

#### Scenario: zdiff3 trimmed context

- GIVEN a `zdiff3` hunk whose common leading and trailing lines were moved outside the markers
- WHEN parsed
- THEN the hunk bounds cover only the marker block and `style` is `diff3`

### Requirement: False positives and malformed input

Marker-like text that is not a complete well-formed block MUST NOT yield a hunk. Indented markers, markers inside a hunk with a different size, a lone `=======` or `>>>>>>>` (for example a Markdown or comment underline) MUST NOT be hunks. A file with a malformed marker structure MUST be listed as inventory-only with `resolvable: false`, reason `malformed` and `malformed{line, reason}` where `reason` is `unclosed`, `nested` or `missing_separator`; it MUST NOT yield partial hunks and MUST NOT fail the whole call.

#### Scenario: Literal marker in documentation

- GIVEN a `.md`-style fixture or a TS string holding an indented or lone `=======`
- WHEN the inventory runs
- THEN no hunk is reported for it

#### Scenario: Unterminated block

- GIVEN a start marker with no end marker
- WHEN parsed
- THEN the file is listed with reason `malformed`, `malformed.reason` `unclosed` and no hunks, and other files are still reported

#### Scenario: Nested markers

- GIVEN a start marker followed by another start marker of the same size before an end marker
- WHEN parsed
- THEN the file is listed with reason `malformed` and `malformed.reason` `nested`

### Requirement: Role labelling

Each hunk side MUST be labelled by marker position, never only by git's `ours`/`theirs`: the first section is always `current` (HEAD at conflict time) and the second is always `incoming`. Roles MUST NOT be derived from the state files. The result MUST include `repository.operation`, one of `merge`, `rebase`, `am`, `cherry_pick`, `revert`, `ambiguous`, `none_detected` or `no_repository`, and `repository.roles` giving the meaning of each position: `current` is `branch_head` (merge), `rebase_onto` (rebase) or `head` (am, cherry_pick, revert); `incoming` is `merged_branch`, `replayed_commit`, `applied_patch`, `picked_commit` or `reverted_commit_inverse`. Under rebase, `current` is the upstream/onto side, not the user's commit, and the user's commit being replayed is `incoming`. When more than one state file is present, the operation MUST be `ambiguous` and MUST NOT be guessed by precedence. When the operation is `ambiguous`, `none_detected` or `no_repository`, both role meanings MUST be `unverified` while the positional `current`/`incoming` labels remain.

#### Scenario: Merge

- GIVEN `MERGE_HEAD` exists and a diff3 hunk
- WHEN the inventory runs
- THEN `operation` is `merge`, the section before `=======` is `current`, and `roles` is `branch_head`/`merged_branch`

#### Scenario: Rebase

- GIVEN `rebase-merge/` exists
- WHEN the inventory runs
- THEN `operation` is `rebase`, the first section (marker label `HEAD`, the upstream/onto side) is `current` with meaning `rebase_onto`, and the user's replayed commit is `incoming` with meaning `replayed_commit`

#### Scenario: Cherry-pick and revert

- GIVEN `CHERRY_PICK_HEAD`, then separately `REVERT_HEAD`
- WHEN the inventory runs
- THEN `operation` is `cherry_pick` (`head`/`picked_commit`), then `revert` (`head`/`reverted_commit_inverse`)

#### Scenario: Several state files

- GIVEN both `MERGE_HEAD` and `CHERRY_PICK_HEAD` exist
- WHEN the inventory runs
- THEN `operation` is `ambiguous`, both role meanings are `unverified`, and the positional `current`/`incoming` labels are still present

#### Scenario: No state files

- GIVEN markers present but no state files (for example after a stash pop)
- WHEN the inventory runs
- THEN `operation` is `none_detected` and both role meanings are `unverified`

#### Scenario: No repository

- GIVEN markers present and no `.git` above `project_root`
- WHEN the inventory runs
- THEN `operation` is `no_repository` and both role meanings are `unverified`

### Requirement: Content-bound hunk ids and staleness

Each hunk MUST have a `hunk_id` derived from the file path, the hunk's exact bytes (opener through closer, markers included) and `k`, the count of earlier identical hunks in the same file. Any change to the hunk's bytes MUST yield a different id; edits elsewhere in the file MUST NOT change it. The result MUST include an `inventory_hash`. A hunk id that is unknown or no longer matches the file bytes MUST be treated as stale (`STALE_WORKSPACE` by consumers).

#### Scenario: Stable ids

- GIVEN an unchanged workspace
- WHEN the tool runs twice
- THEN hunk ids and `inventory_hash` are identical

#### Scenario: Edit inside the hunk changes the id

- GIVEN one byte inside a hunk is edited
- WHEN the tool runs again
- THEN that hunk id differs

#### Scenario: Edit outside the hunk keeps the id

- GIVEN a byte outside every hunk of the file is edited, or an earlier hunk is resolved by hand
- WHEN the tool runs again
- THEN the remaining hunk ids are unchanged

#### Scenario: Identical hunks in one file

- GIVEN two byte-identical hunks in the same file
- WHEN the tool runs
- THEN they get different ids through `k`

### Requirement: Compact hunk views and suggestions

Each hunk MUST report its line range, role-labelled texts and, only when a base exists, the base text. Output MUST NOT include unconflicted file content beyond the bounded context lines. Each hunk MUST carry a `classification` of `identical` (both sides byte-equal), `whitespace_only` (sides have equal TS-scanner token sequences; only for TS and JSON files, never for templates), `one_side_equals_base` (only with a base), or `needs_judgment`, and a `suggestion` that is a choice or `null`: `current` for `identical`, the changed side for `one_side_equals_base`, and `null` for `whitespace_only` and `needs_judgment`. Suggestions MUST NOT cause any change; resolution is never automatic.

#### Scenario: Identical sides

- GIVEN equal current and incoming text
- WHEN classified
- THEN `classification` is `identical` and `suggestion` is `current`

#### Scenario: One side equals base

- GIVEN a diff3 hunk where `current` equals `base`
- WHEN classified
- THEN `classification` is `one_side_equals_base` and `suggestion` is `incoming`

#### Scenario: No base available

- GIVEN a `merge`-style hunk with different sides
- WHEN classified
- THEN `one_side_equals_base` is never emitted and `classification` is `needs_judgment` unless `whitespace_only`

#### Scenario: Whitespace only

- GIVEN a TS or JSON hunk whose sides differ only by indentation
- WHEN classified
- THEN `classification` is `whitespace_only` and `suggestion` is `null`

#### Scenario: Template whitespace

- GIVEN an Angular template hunk whose sides differ only by whitespace
- WHEN classified
- THEN `classification` is `needs_judgment`

### Requirement: File scope and inventory-only files

Each conflicted file MUST be listed with `class` (`typescript`, `template`, `json`, `lockfile`, `generated`, `project_config`, `binary` or `unsupported`), `resolvable`, `gate` and `strength`. Hunks MUST be shown for `typescript` (gate `typescript_diagnostics`, strength `compiler`), `template` (gate `angular_template_check`, strength `advisory`, stated as weaker) and `json` (gate `json_parse`, strength `syntax_only`, no semantic check, stated) files. A `typescript` file outside the program or a `template` outside the project's template evidence MUST show hunks with `resolvable: false` and reason `outside_program` or `outside_template_evidence`. Inventory-only files MUST be listed with `resolvable: false`, a `reason`, a continuation `hint` and no hunks: lockfiles, generated files, binary files that contain a marker opener prefix, `project_config` (the tsconfig chain), unsupported types (YAML, Markdown and any other type, reason `unsupported_type`), non-UTF-8 text and malformed files. Every `resolvable: false` file MUST carry a `hint`. `project_config` is inventory-only because tsconfig files are JSONC (comments, trailing commas), so the strict JSON gate would reject valid results, and editing them changes the program the TypeScript gate depends on; every other `.json` file gets the parse gate. Files in `node_modules`, `.yarn` and `.git` and symlinks MUST be skipped.

#### Scenario: Supported types

- GIVEN conflicted `.ts`, `.html` and `.json` files
- WHEN the inventory runs
- THEN each reports hunks with its own `gate` and `strength`

#### Scenario: Lockfile

- GIVEN `package-lock.json` containing conflict markers
- WHEN the inventory runs
- THEN it is class `lockfile`, inventory-only, with a continuation hint and no hunks

#### Scenario: tsconfig

- GIVEN `tsconfig.json` in the tsconfig chain containing conflict markers
- WHEN the inventory runs
- THEN it is class `project_config`, inventory-only, with a continuation hint and no hunks

#### Scenario: Markdown or YAML

- GIVEN `README.md` or a `.yml` file with a well-formed block
- WHEN the inventory runs
- THEN it is class `unsupported`, inventory-only, reason `unsupported_type`, with a hint and no hunks

#### Scenario: Binary file

- GIVEN a file with a NUL byte in its first 8000 bytes that contains a marker opener prefix
- WHEN the inventory runs
- THEN it is class `binary`, inventory-only, and its content is not returned

### Requirement: Bounded output

The tool MUST bound files scanned, file size and hunks returned, and MUST report `scan.truncated: true` with the reason when a scan bound is hit. Hunks MUST be paginated (default 20) with `total_hunks`, `remaining`, `has_more` and `next_offset`. A truncated result MUST NOT claim completeness.

#### Scenario: Hunk cap

- GIVEN more hunks than the page limit
- WHEN the tool runs
- THEN `has_more` is true and `remaining` reports how many hunks are left

#### Scenario: Scan bound

- GIVEN more entries than the walk limit
- WHEN the tool runs
- THEN `scan.truncated` is true with its reason

### Requirement: Registered as a read-only tool

`ast_get_conflicts` MUST be a strict-input read-only tool (`additionalProperties: false`) available on all platforms, whose output is validated against a declared schema. Its input is `project_root`, optional `offset`, `limit`, `context_lines` and `max_side_lines`.

#### Scenario: Strict input

- GIVEN an unknown input property
- WHEN the tool is called
- THEN it returns `INVALID_INPUT`
