import { describe, expect, it } from "vite-plus/test";

import {
  buildPayloadFromFields,
  extractWorkflowPayloadFields,
  fieldsFromJsonText,
  generateRunKey,
  initialFieldValues,
  jsonTextFromFields,
} from "./startWorkflow.logic";

const ticketSchema = {
  type: "object",
  properties: {
    project: { type: "string" },
    ticketId: { type: "string" },
    ticket: { type: "string" },
    branchPrefix: { type: "string" },
    startFromOrigin: { type: "boolean" },
    priority: { type: "number" },
    mode: { anyOf: [{ const: "fast" }, { const: "thorough" }] },
  },
  required: ["project", "ticketId", "ticket"],
  additionalProperties: false,
} as const;

describe("startWorkflow.logic", () => {
  it("extracts typed fields from an object payload JSON Schema", () => {
    const fields = extractWorkflowPayloadFields(ticketSchema);
    expect(fields).toEqual([
      { name: "project", required: true, kind: "project", nullable: false },
      { name: "ticketId", required: true, kind: "string", nullable: false },
      { name: "ticket", required: true, kind: "multiline", nullable: false },
      { name: "branchPrefix", required: false, kind: "string", nullable: false },
      { name: "startFromOrigin", required: false, kind: "boolean", nullable: false },
      { name: "priority", required: false, kind: "number", nullable: false },
      {
        name: "mode",
        required: false,
        kind: "enum",
        enumValues: ["fast", "thorough"],
        nullable: false,
      },
    ]);
  });

  it("returns null for non-object or missing schemas", () => {
    expect(extractWorkflowPayloadFields(undefined)).toBeNull();
    expect(extractWorkflowPayloadFields({ type: "string" })).toBeNull();
  });

  it("builds a clean JSON payload while omitting empty optional fields", () => {
    const fields = extractWorkflowPayloadFields(ticketSchema)!;
    const values = {
      ...initialFieldValues(fields, "/repo/app"),
      ticketId: "DOK-123",
      ticket: "Line 1\nLine 2",
      startFromOrigin: "true",
      priority: "2",
      mode: "fast",
    };
    const result = buildPayloadFromFields(fields, values);
    expect(result).toEqual({
      ok: true,
      value: {
        project: "/repo/app",
        ticketId: "DOK-123",
        ticket: "Line 1\nLine 2",
        startFromOrigin: true,
        priority: 2,
        mode: "fast",
      },
    });
  });

  it("reports validation errors for missing required fields and invalid numbers", () => {
    const fields = extractWorkflowPayloadFields(ticketSchema)!;
    expect(buildPayloadFromFields(fields, { project: "/repo/app" })).toEqual({
      ok: false,
      field: "ticketId",
      reason: "required",
    });
    expect(
      buildPayloadFromFields(fields, {
        project: "/repo/app",
        ticketId: "DOK-123",
        ticket: "Body",
        priority: "nope",
      }),
    ).toEqual({
      ok: false,
      field: "priority",
      reason: "number",
    });
  });

  it("round-trips between form fields and JSON text", () => {
    const fields = extractWorkflowPayloadFields(ticketSchema)!;
    const json = jsonTextFromFields(fields, {
      project: "/repo/app",
      ticketId: "DOK-123",
      ticket: "Details",
      startFromOrigin: "false",
    });
    expect(fieldsFromJsonText(fields, json)).toEqual({
      project: "/repo/app",
      ticketId: "DOK-123",
      ticket: "Details",
      branchPrefix: "",
      startFromOrigin: "false",
      priority: "",
      mode: "",
    });
  });

  it("generates deterministic timestamped run keys", () => {
    const key = generateRunKey("ticket-delivery", new Date(2026, 11, 3, 14, 5, 9));
    expect(key).toBe("ticket-delivery-20261203-140509");
  });
});
