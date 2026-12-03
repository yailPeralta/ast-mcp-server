# Conflict token A/B: whole-file read vs `ast_get_conflicts`

Issue #574. Question: on the committed conflict goldens, how many tokens does one default
`ast_get_conflicts` call cost compared with reading the whole conflicted file?

**Result: on these goldens the tool payload is larger than the file, in every scenario.** This
measurement supports no token-savings claim.

## How it was run

- Command: `yarn benchmark:conflicts` (script: `scripts/benchmark-conflicts.mjs`).
- A: the bytes of `test/fixtures/conflicts/<scenario>/file.txt`, as a plain whole-file read would
  load them.
- B: the serialized `structuredContent` of one `ast_get_conflicts` call with default arguments over
  a temporary project holding that file as `src/file.ts` plus a minimal `tsconfig.json`.
- Token estimate: `gpt-tokenizer` `o200k_base`, the estimator the other benchmarks use. It is an
  estimate, not a billed count. Bytes are UTF-8 byte lengths.
- `token delta %` is `(A - B) / A * 100`; a negative value means the tool payload is larger.
- Commit: `bc08d76` plus this change (uncommitted at measurement time). Node v24.

## Results

| scenario      | hunks | file bytes | file tokens | payload bytes | payload tokens | token delta % |
| ------------- | ----: | ---------: | ----------: | ------------: | -------------: | ------------: |
| merge         |     1 |         89 |          36 |          1108 |            318 |        -783.3 |
| rebase        |     1 |        140 |          58 |          1209 |            358 |        -517.2 |
| cherry-pick   |     1 |        140 |          58 |          1209 |            358 |        -517.2 |
| revert        |     1 |        140 |          58 |          1209 |            351 |        -505.2 |
| crlf          |     1 |        123 |          47 |          1193 |            348 |        -640.4 |
| marker-size-9 |     1 |        118 |          51 |          1179 |            341 |        -568.6 |
| zdiff3        |     1 |         89 |          31 |          1171 |            335 |        -980.6 |

## Reading the table

- Every golden is a 7-line file with one hunk, so the whole file is 31 to 58 tokens. The tool
  payload carries a fixed envelope (repository state, limitations, file entry, page and scan
  metadata, hunk id, labels, classification) of roughly 300 tokens, which dominates.
- The goldens do not cover the regime where a tool could win: large files with few hunks. This
  table says nothing about that regime, and it was not measured. Any savings wording must cite a
  measurement of it, not this table.
- The scenario differences are small and come from label and marker text, not from the operation.
