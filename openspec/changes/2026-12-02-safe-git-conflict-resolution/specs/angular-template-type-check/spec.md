# Delta for Angular Template Type Check

## ADDED Requirements

### Requirement: Check also runs for conflict-resolution plans

A `resolve_conflicts` plan has a template scope made of the Angular templates (`.html`) it edits inside the project's template evidence plus the external templates (`templateUrl`) of components declared in the TS files it edits. When that scope is non-empty, the template check MUST run by default over it and the plan MUST report `template_diagnostics` with the same typed status, reasons and delta rules as for rename plans. Because templates carry weaker evidence than TypeScript, the plan MUST label the template gate as weaker. A completed worsened delta MUST NOT block by default; `block_on_template_errors` and `allow_new_errors` semantics MUST match the rename behavior. Templates outside the evidence MUST NOT be resolvable and are not checked. Inline templates get only the TypeScript delta, and the result says so. If the template scope is empty, or the project is not Angular, `template_diagnostics` MUST be absent and no worker spawned. Rename behavior, its outputs and its hash MUST be unchanged.

#### Scenario: Resolved template breaks a binding

- GIVEN a resolution whose chosen side references a removed component member
- WHEN the plan is prepared
- THEN `template_diagnostics.status` is `completed`, `added_errors` names the error and the gate is labelled weaker

#### Scenario: Compiler-cli missing

- GIVEN an Angular project without `@angular/compiler-cli`
- WHEN a template conflict plan is prepared
- THEN status is `unavailable` with reason `compiler_cli_missing`, never `completed`

#### Scenario: Opt-in blocking

- GIVEN `block_on_template_errors=true` and a completed worsened delta
- WHEN the plan is prepared
- THEN the plan is blocked unless `allow_new_errors` is true

#### Scenario: TS-only conflict plan without external templates

- GIVEN a plan editing only `.ts` files that own no external template
- WHEN prepared
- THEN `template_diagnostics` is absent and no worker is spawned

#### Scenario: Component TS edit checks its template

- GIVEN a plan editing only a component `.ts` file whose `templateUrl` points to a template inside the evidence
- WHEN prepared
- THEN the template check runs over that template and `template_diagnostics` is reported

#### Scenario: Rename unchanged

- GIVEN a rename plan after this change
- WHEN prepared
- THEN its result and `plan_hash` equal the prior behavior
