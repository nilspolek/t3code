import type * as Schema from "effect/Schema";

type WorkflowPayloadFieldKind =
  | "string"
  | "multiline"
  | "project"
  | "number"
  | "boolean"
  | "enum"
  | "json";

export interface WorkflowPayloadField {
  readonly name: string;
  readonly required: boolean;
  readonly kind: WorkflowPayloadFieldKind;
  readonly enumValues?: ReadonlyArray<string>;
  readonly nullable: boolean;
  readonly description?: string;
}

type JsonObject = Readonly<Record<string, Schema.Json>>;

const isJsonObject = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const MULTILINE_FIELD_PATTERN =
  /(?:^|_|-)(?:ticket|description|body|prompt|notes|message|brief|content|details|summary|instructions|feedback)$/i;

const PROJECT_FIELD_PATTERN = /^(?:project|projectPath|projectId)$/i;

const resolveRef = (node: JsonObject, defs: JsonObject | undefined): JsonObject => {
  const ref = node.$ref;
  if (typeof ref !== "string" || defs === undefined) return node;
  const prefix = "#/$defs/";
  if (!ref.startsWith(prefix)) return node;
  const key = ref.slice(prefix.length);
  const target = defs[key];
  return isJsonObject(target) ? target : node;
};

const unwrapNullable = (
  raw: JsonObject,
  defs: JsonObject | undefined,
): { readonly schema: JsonObject; readonly nullable: boolean } => {
  const node = resolveRef(raw, defs);
  if (Array.isArray(node.type) && node.type.includes("null")) {
    const rest = node.type.filter((item) => item !== "null");
    if (rest.length === 1) {
      return { schema: { ...node, type: rest[0] }, nullable: true };
    }
  }
  const branches = Array.isArray(node.anyOf)
    ? node.anyOf
    : Array.isArray(node.oneOf)
      ? node.oneOf
      : null;
  if (branches === null) return { schema: node, nullable: false };
  const resolved = branches.filter(isJsonObject).map((branch) => resolveRef(branch, defs));
  const nonNull = resolved.filter((branch) => branch.type !== "null");
  if (nonNull.length === 1 && nonNull.length < resolved.length && nonNull[0] !== undefined) {
    return { schema: nonNull[0], nullable: true };
  }
  return { schema: node, nullable: false };
};

const stringLiteralsOf = (node: JsonObject, defs: JsonObject | undefined): Array<string> | null => {
  if (
    Array.isArray(node.enum) &&
    node.enum.length > 0 &&
    node.enum.every((v) => typeof v === "string")
  ) {
    return [...node.enum];
  }
  if (typeof node.const === "string") {
    return [node.const];
  }
  const branches = Array.isArray(node.anyOf)
    ? node.anyOf
    : Array.isArray(node.oneOf)
      ? node.oneOf
      : null;
  if (branches === null || branches.length === 0) return null;
  const values: Array<string> = [];
  for (const branch of branches) {
    if (!isJsonObject(branch)) return null;
    const resolved = resolveRef(branch, defs);
    if (typeof resolved.const === "string") {
      values.push(resolved.const);
    } else if (
      Array.isArray(resolved.enum) &&
      resolved.enum.length > 0 &&
      resolved.enum.every((v) => typeof v === "string")
    ) {
      values.push(...resolved.enum);
    } else {
      return null;
    }
  }
  return values.length > 0 ? values : null;
};

const classifyField = (
  name: string,
  raw: JsonObject,
  defs: JsonObject | undefined,
  required: boolean,
): WorkflowPayloadField => {
  const { schema, nullable } = unwrapNullable(raw, defs);
  const description =
    typeof raw.description === "string"
      ? raw.description
      : typeof schema.description === "string"
        ? schema.description
        : undefined;
  const literals = stringLiteralsOf(schema, defs);
  if (literals !== null) {
    return {
      name,
      required,
      kind: "enum",
      enumValues: literals,
      nullable,
      ...(description === undefined ? {} : { description }),
    };
  }
  if (schema.type === "boolean") {
    return {
      name,
      required,
      kind: "boolean",
      nullable,
      ...(description === undefined ? {} : { description }),
    };
  }
  if (schema.type === "number" || schema.type === "integer") {
    return {
      name,
      required,
      kind: "number",
      nullable,
      ...(description === undefined ? {} : { description }),
    };
  }
  if (schema.type === "string") {
    const kind: WorkflowPayloadFieldKind = PROJECT_FIELD_PATTERN.test(name)
      ? "project"
      : MULTILINE_FIELD_PATTERN.test(name)
        ? "multiline"
        : "string";
    return {
      name,
      required,
      kind,
      nullable,
      ...(description === undefined ? {} : { description }),
    };
  }
  return {
    name,
    required,
    kind: "json",
    nullable,
    ...(description === undefined ? {} : { description }),
  };
};

/**
 * Extracts flat object fields from a workflow's JSON Schema payload.
 * Returns `null` when the payload schema is absent or not a JSON object schema.
 */
export function extractWorkflowPayloadFields(
  payloadSchema: Schema.Json | undefined,
): ReadonlyArray<WorkflowPayloadField> | null {
  if (!isJsonObject(payloadSchema)) return null;
  const defs = isJsonObject(payloadSchema.$defs) ? payloadSchema.$defs : undefined;
  const root = resolveRef(payloadSchema, defs);
  if (root.type !== "object" || !isJsonObject(root.properties)) return null;
  const requiredSet = new Set(
    Array.isArray(root.required)
      ? root.required.filter((item): item is string => typeof item === "string")
      : [],
  );
  const fields: Array<WorkflowPayloadField> = [];
  for (const [name, propSchema] of Object.entries(root.properties)) {
    if (!isJsonObject(propSchema)) continue;
    fields.push(classifyField(name, propSchema, defs, requiredSet.has(name)));
  }
  return fields;
}

/** Initial form values for the extracted fields. */
export function initialFieldValues(
  fields: ReadonlyArray<WorkflowPayloadField>,
  defaultProjectRoot?: string,
): Record<string, string> {
  const values: Record<string, string> = {};
  for (const field of fields) {
    if (field.kind === "project" && field.required && defaultProjectRoot) {
      values[field.name] = defaultProjectRoot;
    } else if (field.kind === "boolean") {
      values[field.name] = field.required ? "false" : "";
    } else if (field.kind === "enum" && field.required && field.enumValues?.[0] !== undefined) {
      values[field.name] = field.enumValues[0];
    } else {
      values[field.name] = "";
    }
  }
  return values;
}

type FieldValidationReason = "required" | "boolean" | "number" | "json";

type FieldBuildResult =
  | { readonly ok: true; readonly value: Record<string, Schema.Json> }
  | { readonly ok: false; readonly field: string; readonly reason: FieldValidationReason };

/** Converts form string values into a JSON payload object matching the schema fields. */
export function buildPayloadFromFields(
  fields: ReadonlyArray<WorkflowPayloadField>,
  values: Readonly<Record<string, string>>,
): FieldBuildResult {
  const payload: Record<string, Schema.Json> = {};
  for (const field of fields) {
    const raw = values[field.name] ?? "";
    const trimmed = raw.trim();

    if (field.kind === "boolean") {
      if (trimmed === "") {
        if (field.required) {
          return { ok: false, field: field.name, reason: "required" };
        }
        continue;
      }
      if (trimmed === "true") {
        payload[field.name] = true;
      } else if (trimmed === "false") {
        payload[field.name] = false;
      } else if (trimmed === "null" && field.nullable) {
        payload[field.name] = null;
      } else {
        return { ok: false, field: field.name, reason: "boolean" };
      }
      continue;
    }

    if (field.kind === "number") {
      if (trimmed === "") {
        if (field.required) {
          return { ok: false, field: field.name, reason: "required" };
        }
        continue;
      }
      const parsed = Number(trimmed);
      if (!Number.isFinite(parsed)) {
        return { ok: false, field: field.name, reason: "number" };
      }
      payload[field.name] = parsed;
      continue;
    }

    if (field.kind === "json") {
      if (trimmed === "") {
        if (field.required) {
          return { ok: false, field: field.name, reason: "required" };
        }
        continue;
      }
      try {
        payload[field.name] = JSON.parse(trimmed) as Schema.Json;
      } catch {
        return { ok: false, field: field.name, reason: "json" };
      }
      continue;
    }

    // string, multiline, project, enum
    if (trimmed === "") {
      if (field.required) {
        if (field.nullable) {
          payload[field.name] = null;
          continue;
        }
        return { ok: false, field: field.name, reason: "required" };
      }
      continue;
    }
    payload[field.name] = field.kind === "multiline" ? raw : trimmed;
  }
  return { ok: true, value: payload };
}

/** Formats current form field values into a pretty JSON payload string for the raw JSON tab. */
export function jsonTextFromFields(
  fields: ReadonlyArray<WorkflowPayloadField>,
  values: Readonly<Record<string, string>>,
): string {
  const built = buildPayloadFromFields(fields, values);
  if (built.ok) {
    return JSON.stringify(built.value, null, 2);
  }
  const bestEffort: Record<string, Schema.Json> = {};
  for (const field of fields) {
    const raw = values[field.name] ?? "";
    const trimmed = raw.trim();
    if (trimmed === "" && !field.required) continue;
    if (field.kind === "boolean") {
      if (trimmed === "true") bestEffort[field.name] = true;
      else if (trimmed === "false") bestEffort[field.name] = false;
    } else if (field.kind === "number") {
      const n = Number(trimmed);
      bestEffort[field.name] = Number.isFinite(n) && trimmed !== "" ? n : 0;
    } else if (field.kind === "json") {
      try {
        bestEffort[field.name] = trimmed ? (JSON.parse(trimmed) as Schema.Json) : null;
      } catch {
        bestEffort[field.name] = null;
      }
    } else {
      bestEffort[field.name] = field.kind === "multiline" ? raw : trimmed;
    }
  }
  return JSON.stringify(bestEffort, null, 2);
}

/** Syncs a raw JSON object string back into form field values, or returns null if incompatible. */
export function fieldsFromJsonText(
  fields: ReadonlyArray<WorkflowPayloadField>,
  jsonText: string,
): Record<string, string> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return null;
  }
  if (!isJsonObject(parsed)) return null;
  const next: Record<string, string> = {};
  for (const field of fields) {
    const value = parsed[field.name];
    if (value === undefined || value === null) {
      next[field.name] = "";
    } else if (field.kind === "json") {
      next[field.name] = JSON.stringify(value, null, 2);
    } else if (typeof value === "string") {
      next[field.name] = value;
    } else if (typeof value === "number" || typeof value === "boolean") {
      next[field.name] = String(value);
    } else {
      next[field.name] = JSON.stringify(value);
    }
  }
  return next;
}

/** Generates a readable, unique default run key for a manual start. */
export function generateRunKey(workflowName: string, now: Date = new Date()): string {
  const slug = workflowName
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = [
    now.getFullYear(),
    pad(now.getMonth() + 1),
    pad(now.getDate()),
    "-",
    pad(now.getHours()),
    pad(now.getMinutes()),
    pad(now.getSeconds()),
  ].join("");
  return `${slug || "run"}-${stamp}`;
}
