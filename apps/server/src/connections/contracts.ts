import { Ajv } from "ajv";
import { z } from "zod";
import { ToolSchema, type Tool } from "../../../../packages/core/src/index.js";
import { fail } from "./errors.js";

export type ApprovedTool = Tool & {
  outputSchema?: Tool["inputSchema"];
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
};
type Json = z.infer<z.ZodJSONSchema>;

export const crispyId = "crispy@1";
const nullable = { type: ["string", "null"] };
const fields = {
  opportunityId: { type: "string" }, externalId: nullable, title: nullable,
  buyer: nullable, deadline: nullable, daysLeft: { type: ["number", "null"] },
};
export const crispy: ApprovedTool = {
  name: "crispy_find_tenders",
  inputSchema: {
    type: "object", additionalProperties: false, required: ["deadline_within_days"],
    properties: { deadline_within_days: { type: "number", minimum: 1, maximum: 7 } },
  },
  outputSchema: {
    type: "object", required: ["count", "tenders"],
    properties: {
      count: { type: "integer", minimum: 0 },
      tenders: { type: "array", items: {
        type: "object", properties: fields, required: Object.keys(fields),
      } },
    },
  },
};

// Providers can advertise optional filters beyond Milk's narrower built-in.
// Require the one accepted argument to still exist under its canonical name.
export function supportsCrispy(schema: ApprovedTool["inputSchema"]) {
  return z.object({
    properties: z.object({
      deadline_within_days: z.object({ type: z.enum(["number", "integer"]) }),
    }),
  }).safeParse(schema).success;
}

const tenders = z.object({
  count: z.int().nonnegative(),
  tenders: z.array(z.object({
    opportunityId: z.string(), externalId: z.string().nullable(),
    title: z.string().nullable(), buyer: z.string().nullable(),
    deadline: z.string().nullable(), daysLeft: z.number().nullable(),
  })),
});

export function projectCrispy(value: Json) {
  const result = tenders.safeParse(value);
  return result.success ? result.data : fail("INVALID_RESPONSE");
}

// Accept a bounded common subset of draft 7 and 2020-12. Never compile
// provider patterns, references, custom keywords or recursive definitions.
const keywords = new Set([
  "type", "title", "description", "default", "examples", "enum", "const",
  "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf",
  "minLength", "maxLength", "minItems", "maxItems", "minProperties", "maxProperties",
  "required", "properties", "additionalProperties", "items", "anyOf", "oneOf", "allOf",
]);
function supported(value: Json, depth = 0): boolean {
  if (depth > 12 || !value || typeof value !== "object" || Array.isArray(value)) return false;
  const nested = (child: Json) => supported(child, depth + 1);
  return Object.entries(value).every(([key, item]) => {
    if (!keywords.has(key)) return false;
    if (key === "items") return nested(item);
    if (key === "additionalProperties") return typeof item === "boolean" || nested(item);
    if (key === "properties") return !!item && typeof item === "object" &&
      !Array.isArray(item) && Object.values(item).every(nested);
    if (["anyOf", "oneOf", "allOf"].includes(key)) return Array.isArray(item) && item.every(nested);
    return true;
  });
}

const ajv = new Ajv({ strict: true, ownProperties: true, allowUnionTypes: true, logger: false });
function bounded({ $schema, ...body }: Tool["inputSchema"]) {
  if ($schema !== undefined && ![
    "https://json-schema.org/draft/2020-12/schema", "http://json-schema.org/draft-07/schema#",
  ].includes(String($schema))) fail("TOOL_DENIED");
  if (body.type !== "object" || Buffer.byteLength(JSON.stringify(body)) > 16384 || !supported(body)) {
    fail("TOOL_DENIED");
  }
  return body;
}

export function validator(schema: Tool["inputSchema"]) {
  const body = bounded(schema);
  try {
    return ajv.compile(body);
  } finally {
    ajv.removeSchema(body);
  }
}

const advertised = ToolSchema.extend({
  outputSchema: ToolSchema.shape.inputSchema.optional(),
  annotations: z.object({
    readOnlyHint: z.boolean().optional(), destructiveHint: z.boolean().optional(),
  }).optional(),
}).strip();

export function candidate(raw: unknown, token?: string): ApprovedTool | undefined {
  const parsed = advertised.safeParse(raw);
  if (!parsed.success) return;
  const { annotations, ...tool } = parsed.data;
  if (annotations?.readOnlyHint === false || annotations?.destructiveHint === true) return;
  try {
    checkPayload(tool, token);
    bounded(tool.inputSchema);
    if (tool.outputSchema) bounded(tool.outputSchema);
    return parsed.data;
  } catch {
    return;
  }
}

export function compiles(tool: ApprovedTool) {
  try {
    validator(tool.inputSchema);
    if (tool.outputSchema) validator(tool.outputSchema);
    return true;
  } catch {
    return false;
  }
}

// Bearer credentials belong only in the server-side transport header.
export function checkPayload(value: Json, token?: string, depth = 0) {
  if (depth > 48 || (token && typeof value === "string" && value.includes(token))) {
    fail("INVALID_RESPONSE");
  }
  if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      const field = key.replace(/([a-z])([A-Z])/g, "$1_$2");
      if (/(?:^|[_-])(token|credentials?|authorization|password|secret|api[_-]?key|cookie)$/i.test(field) ||
          (token && key.includes(token))) fail("INVALID_RESPONSE");
      checkPayload(child, token, depth + 1);
    }
  }
}
