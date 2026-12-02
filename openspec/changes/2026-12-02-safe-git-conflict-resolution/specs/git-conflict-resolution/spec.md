# Git Conflict Resolution Specification

## Purpose

`ast_resolve_conflicts` prepares a per-hunk resolution plan through the existing hash-bound, compiler-gated plan chain. Nothing is automatic: every hunk needs an explicit choice. Apply stays `ast_apply_operation`. The git index is never touched.

## Requirements

### Requirement: Explicit per-hunk choices

The prepare input MUST be strict (`additionalProperties: false`, nested objects included) and MUST list `project_root` and a `resolutions` array (1 to 2000 items) of `{ hunk_id, choice, text? }` where `choice` is one of `current`, `incoming`, `both_current_first`, `both_incoming_first`, `custom`, with `text` required for `custom` and forbidden otherwise (each `text` ≤ 64 KiB, ≤ 1 MiB in total). Optional `allow_new_errors` and `block_on_template_errors` default to `false`. Coverage MUST be complete workspace-wide: every hunk in every resolvable conflicted file in the workspace MUST have exactly one resolution, and no partial plan MUST exist. Errors MUST follow the error mapping table below. Suggestions MUST NOT be applied implicitly.

#### Scenario: Complete choices

- GIVEN a workspace with two hunks and a choice for each
- WHEN prepared
- THEN a plan with `kind: resolve_conflicts` is returned with a `plan_hash`

#### Scenario: Missing choice

- GIVEN two hunks and a choice for one
- WHEN prepared
- THEN `MUTATION_BLOCKED` names the unresolved hunk and no plan exists

#### Scenario: Duplicate id

- GIVEN two resolutions with the same `hunk_id`
- WHEN prepared
- THEN `INVALID_INPUT` is returned

#### Scenario: custom without text

- GIVEN `choice: custom` and no `text`
- WHEN prepared
- THEN `INVALID_INPUT` is returned

#### Scenario: Both-sides ordering

- GIVEN `both_incoming_first`
- WHEN previewed
- THEN the resulting region is incoming text followed by current text, markers removed

### Requirement: Content-bound hunk ids and staleness

Prepare MUST re-read the files and recompute hunk ids. A resolution whose `hunk_id` is unknown or no longer matches the file bytes MUST return `STALE_WORKSPACE`. Apply MUST re-verify the plan hash and workspace hash and refuse a stale plan with `CONFLICT`, writing nothing.

#### Scenario: Stale hunk at prepare

- GIVEN a hunk edited after the inventory ran
- WHEN prepare receives its old id
- THEN `STALE_WORKSPACE` is returned

#### Scenario: Stale plan at apply

- GIVEN a planned file changed between prepare and apply
- WHEN apply runs
- THEN `CONFLICT` is returned and nothing is written

### Requirement: Multi-file plan through the existing chain

All resolvable conflicted files in the workspace MUST go in one plan built through the existing plan pipeline: project lock, fresh workspace snapshot, before/after diagnostics delta, disk-equals-program check, per-file original/updated hashes, `post_workspace_hash`, block evaluation and a `plan_hash`. Prepare MUST NOT write. A preview MUST be available on every platform. Apply MUST go through `ast_apply_operation` with rollback and receipts as for other kinds.

#### Scenario: Prepare writes nothing

- GIVEN a valid request
- WHEN prepared
- THEN the workspace hash is unchanged

#### Scenario: Resolution across files

- GIVEN two conflicted TS files and resolutions for every hunk of both
- WHEN prepared
- THEN one plan covers both files and the delta is computed on the whole set

#### Scenario: Partial resolution across files refused

- GIVEN two conflicted TS files and resolutions for every hunk of only one
- WHEN prepared
- THEN `MUTATION_BLOCKED` names the unresolved hunks of the other file and no plan exists

#### Scenario: Apply roundtrip

- GIVEN a prepared, unblocked plan on a Linux host with the apply guard allowed
- WHEN `ast_apply_operation` runs with the `operation_id`
- THEN files equal the plan's updated hashes and a receipt exists

### Requirement: Byte confinement and zero residual markers

Prepare MUST throw `MUTATION_BLOCKED`, and no plan MUST exist, if any updated file would differ from its original outside a resolved hunk's region, or if any conflict marker remains in an updated file. The `custom` text MUST be limited to the hunk region and MUST NOT contain any marker-like line (`<`, `|`, `=` or `>` repeated at least the hunk's marker size, at column 0).

#### Scenario: Write outside hunk

- GIVEN a resolution that would alter bytes outside its hunk
- WHEN prepared
- THEN `MUTATION_BLOCKED` is returned with a confinement reason and no plan exists

#### Scenario: Marker in custom text

- GIVEN a `custom` text containing a single `=======` line of the hunk's marker size
- WHEN prepared
- THEN `MUTATION_BLOCKED` is returned with a marker reason and no plan exists

#### Scenario: Surrounding bytes preserved

- GIVEN a resolved file with CRLF endings
- WHEN the plan is prepared
- THEN bytes outside the hunks, including CRLF, are identical to the original

### Requirement: Per-file-type verification gates

The plan result MUST report per file `resolution.files[].checks[]` of `{gate, strength}`. TS/TSX (`typescript_diagnostics`, `compiler`): new TypeScript errors yield a blocked plan unless `allow_new_errors`, as for existing kinds. Angular templates (`angular_template_check`, `advisory`): the template check runs and is reported with its typed status and explicitly as weaker than the TypeScript gate. JSON (`json_parse`, `syntax_only`): the result MUST parse as strict JSON with no duplicate key in any object, otherwise prepare throws `MUTATION_BLOCKED` and no plan exists; `allow_new_errors` MUST NOT waive it, and the result states that no semantic check ran. Byte confinement is reported as `byte_confinement`, `structural`. A resolution targeting an inventory-only file (including `project_config`, which is inventory-only because tsconfig is JSONC and editing it changes the program the TS gate depends on) or a `resolvable: false` file MUST return `INVALID_INPUT`.

#### Scenario: TS new error blocks

- GIVEN a choice that introduces a type error
- WHEN prepared
- THEN the plan is `blocked` unless `allow_new_errors` is true

#### Scenario: Invalid JSON refused

- GIVEN a resolution leaving unparseable JSON
- WHEN prepared
- THEN `MUTATION_BLOCKED` is returned with a parse reason and no plan exists, even with `allow_new_errors`

#### Scenario: Duplicate JSON key refused

- GIVEN a resolution that leaves an object with the same key twice
- WHEN prepared
- THEN `MUTATION_BLOCKED` is returned and no plan exists

#### Scenario: Valid JSON states weakness

- GIVEN a JSON resolution that parses
- WHEN prepared
- THEN its check is `json_parse` with strength `syntax_only` and no semantic check is claimed

#### Scenario: Lockfile rejected

- GIVEN a hunk id from `package-lock.json`
- WHEN prepared
- THEN `INVALID_INPUT` is returned

#### Scenario: Compiler evidence incomplete

- GIVEN the TypeScript delta cannot be computed completely
- WHEN prepared
- THEN `INCOMPLETE_EVIDENCE` is returned or the plan is blocked, never reported as verified

### Requirement: Error mapping

Prepare and apply MUST use only existing public codes, mapped exactly as follows (this table is identical in the design):

| Condition                                                                                                                                                                                                                 | Code                                                 |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| Missing `project_root`, or a root that is not a project (both tools)                                                                                                                                                      | INVALID_INPUT or PROJECT_NOT_FOUND (existing)        |
| Unknown or no-longer-matching `hunk_id`                                                                                                                                                                                   | STALE_WORKSPACE                                      |
| Malformed request: duplicate `hunk_id`, `text` without `custom`, `custom` without `text`, size limits, a resolution targeting an inventory-only or `resolvable: false` file                                               | INVALID_INPUT                                        |
| Missing coverage (any hunk of any resolvable conflicted file has no resolution), a malformed conflicted program file in the workspace, confinement violation, marker in replacement or residual marker, JSON gate failure | MUTATION_BLOCKED (thrown at prepare; no plan exists) |
| New TypeScript errors without `allow_new_errors`, or a worsened template delta with `block_on_template_errors`                                                                                                            | Blocked plan with `block_reason` (existing behavior) |
| Truncated walk at prepare (coverage unprovable)                                                                                                                                                                           | INCOMPLETE_EVIDENCE                                  |
| No conflicts at prepare                                                                                                                                                                                                   | NOT_FOUND                                            |
| Plan stale at apply (file or workspace drift)                                                                                                                                                                             | CONFLICT (existing)                                  |

#### Scenario: Malformed program file elsewhere

- GIVEN a malformed conflicted program file the request cannot resolve
- WHEN prepared
- THEN `MUTATION_BLOCKED` is returned and no plan exists

#### Scenario: Truncated walk

- GIVEN the inventory walk hits a bound inside the prepare lock
- WHEN prepared
- THEN `INCOMPLETE_EVIDENCE` is returned

#### Scenario: Nothing to resolve

- GIVEN a workspace with no conflict markers
- WHEN prepared
- THEN `NOT_FOUND` is returned

### Requirement: Git index and git state untouched

Neither prepare nor apply MUST read-modify, stage, continue or abort git operations, nor spawn git. After apply, the `.git` directory MUST be byte-identical. Resolved files remain unstaged.

#### Scenario: Index unchanged after apply

- GIVEN an applied plan
- WHEN `.git` is compared with its pre-prepare state
- THEN no byte differs

### Requirement: Platform visibility

`ast_resolve_conflicts` MUST be available wherever prepare works. `ast_apply_operation` visibility MUST be unchanged: off Linux or without the apply guard it is absent from the catalog, and prepare and preview still work.

#### Scenario: Non-Linux host

- GIVEN a non-Linux host
- WHEN the catalog is listed
- THEN `ast_resolve_conflicts` is present and `ast_apply_operation` is absent

### Requirement: Concurrency and cancellation

Prepare MUST honor the per-project lock, queue limits and deadline. Existing public errors (`PROJECT_QUEUE_FULL`, `QUEUE_WAIT_TIMEOUT`, `REQUEST_CANCELLED`, `OPERATION_DEADLINE_EXCEEDED`) MUST apply unchanged. No new public error code MUST be added.

#### Scenario: Cancelled prepare

- GIVEN the request is cancelled during prepare
- WHEN cancellation is observed
- THEN `REQUEST_CANCELLED` is returned and nothing is written

### Requirement: No unmeasured savings claims

Tool descriptions, README and the skill MUST NOT claim token savings unless backed by a measured, scenario-labelled A/B.

#### Scenario: Docs scan

- GIVEN the changed docs and descriptions
- WHEN scanned for savings claims
- THEN each claim cites a labelled measurement or none exist
