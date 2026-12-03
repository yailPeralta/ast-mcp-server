import { ts } from "ts-morph";
import { PublicOperationalError } from "./public-errors.js";

export type ResolvableFileClass = "typescript" | "template" | "json";
export type GateName =
  "typescript_diagnostics" | "angular_template_check" | "json_parse" | "byte_confinement";
export type GateStrength = "compiler" | "advisory" | "syntax_only" | "structural";
export interface GateCheck {
  readonly gate: GateName;
  readonly strength: GateStrength;
}

const PRIMARY_CHECK: Readonly<Record<ResolvableFileClass, GateCheck>> = {
  typescript: { gate: "typescript_diagnostics", strength: "compiler" },
  template: { gate: "angular_template_check", strength: "advisory" },
  json: { gate: "json_parse", strength: "syntax_only" },
};

const CONFINEMENT_CHECK: GateCheck = { gate: "byte_confinement", strength: "structural" };

/** The checks reported for a resolved file, strongest first; confinement always runs. */
export function checksForFileClass(fileClass: ResolvableFileClass): readonly GateCheck[] {
  return [PRIMARY_CHECK[fileClass], CONFINEMENT_CHECK];
}

function blocked(file: string, reason: string): PublicOperationalError {
  return new PublicOperationalError(
    "MUTATION_BLOCKED",
    `The operation is blocked: ${file} ${reason}`,
  );
}

function propertyName(name: ts.PropertyName): string | undefined {
  return ts.isStringLiteral(name) || ts.isIdentifier(name) ? name.text : undefined;
}

function findDuplicateKey(node: ts.Node): string | undefined {
  if (ts.isObjectLiteralExpression(node)) {
    const seen = new Set<string>();
    for (const property of node.properties) {
      const key = ts.isPropertyAssignment(property) ? propertyName(property.name) : undefined;
      if (key === undefined) continue;
      if (seen.has(key)) return key;
      seen.add(key);
    }
  }
  return ts.forEachChild(node, findDuplicateKey);
}

/**
 * Strict JSON gate: the text must parse and no object may repeat a key. `JSON.parse` alone
 * accepts duplicate keys and keeps the last one, which silently drops a side of the merge.
 */
export function assertStrictJson(text: string, file: string): void {
  try {
    JSON.parse(text);
  } catch {
    throw blocked(file, "is not valid JSON after resolution.");
  }
  const duplicate = findDuplicateKey(ts.parseJsonText(file, text));
  if (duplicate !== undefined)
    throw blocked(file, `has a duplicate key "${duplicate}" after resolution.`);
}
