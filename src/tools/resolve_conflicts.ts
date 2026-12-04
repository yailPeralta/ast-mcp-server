import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { prepareResolveConflicts } from "../services/conflict-resolution-operation.js";
import { createRequestContext } from "../services/request-context.js";
import { ResolveConflictsOutputSchema, serializePreparedOperation } from "./operation-schema.js";
import { createToolErrorContext, errorResult, structuredResult } from "./result.js";

const TOOL_NAME = "ast_resolve_conflicts";
const MAX_RESOLUTIONS = 2000;
const MAX_TEXT_CHARACTERS = 64 * 1024;

const ResolutionSchema = z
  .object({
    hunk_id: z.string().min(1).describe("Hunk id from ast_get_conflicts (16 hex characters)."),
    choice: z
      .enum(["current", "incoming", "both_current_first", "both_incoming_first", "custom"])
      .describe("Which side to keep. `custom` replaces the hunk with `text`."),
    text: z
      .string()
      .max(MAX_TEXT_CHARACTERS)
      .optional()
      .describe("Replacement text. Required for `custom` and forbidden for every other choice."),
  })
  .strict();

const InputSchema = z
  .object({
    project_root: z
      .string()
      .describe("Absolute project directory containing tsconfig.json, or the config path."),
    resolutions: z
      .array(ResolutionSchema)
      .min(1)
      .max(MAX_RESOLUTIONS)
      .describe("Exactly one resolution for every hunk of every resolvable conflicted file."),
    allow_new_errors: z
      .boolean()
      .default(false)
      .describe("Permit a plan with new TypeScript errors after explicit review."),
    block_on_template_errors: z
      .boolean()
      .default(false)
      .describe(
        "Block the plan when a completed template check adds template errors. allow_new_errors still waives it.",
      ),
  })
  .strict();

export function registerResolveConflicts(server: McpServer): void {
  server.registerTool(
    TOOL_NAME,
    {
      title: "Prepare a git conflict resolution",
      description:
        "Prepares one hash-bound plan that resolves every conflict hunk of every resolvable conflicted file in the workspace, without writing. Every hunk needs an explicit choice; nothing is applied implicitly and no partial plan exists. Get hunk ids from ast_get_conflicts, review the preview, then apply the returned operation_id and plan_hash with ast_apply_operation. resolution.files[].checks lists the gate and strength per file: TypeScript diagnostics are compiler-backed, the Angular template check is advisory, JSON is a syntax-only parse, and byte confinement is structural. Git is never run and the index is never touched; resolved files are not staged.",
      inputSchema: InputSchema,
      outputSchema: ResolveConflictsOutputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ project_root, resolutions, allow_new_errors, block_on_template_errors }, extra) => {
      const requestContext = createRequestContext(extra.signal);
      try {
        const prepared = await prepareResolveConflicts(
          {
            projectRoot: project_root,
            resolutions,
            allowNewErrors: allow_new_errors,
            blockOnTemplateErrors: block_on_template_errors,
          },
          requestContext,
        );
        return structuredResult({
          ...serializePreparedOperation(prepared.operation),
          resolution: prepared.resolution,
        });
      } catch (error) {
        return errorResult(error, createToolErrorContext(TOOL_NAME, project_root));
      }
    },
  );
}

// prettier-ignore
export const toolDescriptor = Object.freeze({ name: TOOL_NAME, register: registerResolveConflicts, compatibility: "optional", effect: "prepare", batch: "prepare", directOutputFormats: Object.freeze(["json"] as const) }) satisfies import("./catalog.js").ToolDescriptor<typeof TOOL_NAME>;
