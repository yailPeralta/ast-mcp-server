# Delta for Declared Tool Contracts

## ADDED Requirements

### Requirement: New conflict tools re-pin inventory per slice

Each slice that adds a tool or kind MUST re-baseline, in the same PR, the inventory fixture (`test/fixtures/tool-inventory.json`, `tools_list_sha256`), `scripts/registry-consumer-smoke.mjs` and `scripts/canary-local-mcp.mjs` digest pins (the canary pin computed from its own guard=allow run), and the declared-contracts fixture. Slice 1 adds `ast_get_conflicts`; slice 2 adds `ast_resolve_conflicts` and the `resolve_conflicts` kind in the `ast_apply_operation` output schema (the preview output schema carries no `kind` and is unchanged). The shared `PreparedOperationOutputSchema` kind enum and the three existing prepare tool contracts MUST remain unchanged. Existing tool descriptions and input schemas MUST remain unchanged unless the slice declares the change. New tools absent from the public baseline MUST pass the declared-contract comparison as additions and be declared where the comparison requires it. Each slice's tool inventory count MUST be asserted in the catalog, MCP integration and batch tests.

#### Scenario: Slice 1 pins

- GIVEN slice 1 merged
- WHEN the inventory tests, registry smoke and canary run
- THEN each pin matches its own digest and `ast_get_conflicts` is in the inventory with `additionalProperties: false`

#### Scenario: Slice 2 pins

- GIVEN slice 2 merged
- WHEN the same checks run
- THEN pins match again and `ast_resolve_conflicts` is present; `ast_apply_operation` stays platform-conditional

#### Scenario: Canary pin source

- GIVEN a new canary pin is needed
- WHEN it is produced
- THEN it comes from the canary's guard=allow run

#### Scenario: Silent drift of existing tools

- GIVEN an existing undeclared tool changed
- WHEN the comparison runs
- THEN it fails naming that tool

#### Scenario: Declaration lifecycle

- GIVEN the public baseline advances to a release containing the new tools
- WHEN the smoke runs with their declarations present
- THEN the stale-declaration rule fails until they are removed
