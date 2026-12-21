import { z } from "zod";
import { argumentDescription, toolDescription } from "./guidance";
import { metaKeys } from "../constants";
import type { ApiOperation, OperationDescription } from "../discovery";
import { Json } from "../events";
import { errorStatus } from "../errors";
import type { AnswerOf, Gate, OperationDefinition } from "./definition";

// Pure functions from a definition to each surface it generates: GET /api, discovery, the
// authoring MCP tools and their results, and the reference rows. The host serves
// them; tools/reference.ts writes them out.

type JsonSchema = Record<string, unknown>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function jsonSchema(schema: z.ZodType): JsonSchema {
  const { $schema: _, ...rest } = z.toJSONSchema(schema, { io: "input" });
  return rest;
}

/** The request body's JSON Schema, or null when it takes none or takes raw bytes. */
export function bodySchema(definition: OperationDefinition): JsonSchema | null {
  const { body } = definition.input;
  return body === undefined || body === "bytes" ? null : jsonSchema(body);
}

/** How a gate reads in GET /api and the reference. */
export function gateText(gate: Gate): string {
  switch (gate.kind) {
    case "public":
      return "none";
    case "host":
      return `host ${gate.action}`;
    case "rows":
      return `${gate.action}, per row`;
    case "artifact":
      return gate.action;
  }
}

/** One operation as GET /api lists it. */
export function apiEntry(definition: OperationDefinition): ApiOperation {
  return {
    name: definition.name,
    tool: definition.tool,
    method: definition.http.method,
    path: definition.http.path,
    gate: gateText(definition.gate),
    scope: definition.scope,
    ...(definition.requires === undefined ? {} : { requires: definition.requires }),
    description: definition.description,
    input: bodySchema(definition),
  };
}

/** One operation as an artifact's discovery lists it, with the artifact's ID in its path. */
export function discoveryEntry(
  definition: OperationDefinition,
  artifact: string,
): OperationDescription {
  return {
    name: definition.name,
    method: definition.http.method,
    path: definition.http.path.replace("{artifact}", artifact),
    description: definition.description,
    input: bodySchema(definition),
  };
}

/**
 * The line a one-per-operation listing shows: the description up to its first full stop or colon,
 * without it. Only one followed by whitespace or the end counts, so `listing.property` or
 * `sha256:abc` stays whole.
 */
export function summaryLine(definition: OperationDefinition | string): string {
  const description = typeof definition === "string" ? definition : toolDescription(definition);
  return /^(.*?)[.:](?=\s|$)/s.exec(description)?.[1] ?? description;
}

const expectedRevision: JsonSchema = {
  type: "integer",
  minimum: 1,
};

const bytesArgument: JsonSchema = {
  type: "string",
  contentEncoding: "base64",
};

type Part = { readonly name: string; readonly required: boolean; readonly schema: JsonSchema };

/** Every MCP argument a definition takes, in order, duplicates kept so a test can refuse them. */
function argumentParts(definition: OperationDefinition): Part[] {
  const { path, query, body, bodyArgument, precondition } = definition.input;
  const parts: Part[] = [];
  for (const object of [path, query, body === "bytes" || bodyArgument ? undefined : body]) {
    if (object === undefined) continue;
    const schema = jsonSchema(object);
    const properties = isRecord(schema["properties"]) ? schema["properties"] : {};
    const required = new Set(Array.isArray(schema["required"]) ? schema["required"] : []);
    for (const [name, property] of Object.entries(properties))
      parts.push({
        name,
        required: required.has(name),
        schema: isRecord(property) ? property : {},
      });
  }
  if (body === "bytes") parts.push({ name: "bytes", required: true, schema: bytesArgument });
  else if (body !== undefined && bodyArgument !== undefined) {
    // A body with a field it requires cannot be left out; an open one, such as a tool's arguments,
    // may be sent as nothing.
    const schema = jsonSchema(body);
    const required = Array.isArray(schema["required"]) && schema["required"].length > 0;
    parts.push({ name: bodyArgument, required, schema });
  }
  if (precondition === "revision")
    parts.push({ name: "expectedRevision", required: true, schema: expectedRevision });
  return parts;
}

/** The MCP argument names, duplicates included. */
export function mcpArgumentNames(definition: OperationDefinition): string[] {
  const { path, query, body, bodyArgument, precondition } = definition.input;
  const names = [path, query, body === "bytes" || bodyArgument ? undefined : body].flatMap(
    (object) => (object === undefined ? [] : Object.keys(object.shape)),
  );
  if (body === "bytes") names.push("bytes");
  else if (bodyArgument !== undefined) names.push(bodyArgument);
  if (precondition === "revision") names.push("expectedRevision");
  return names;
}

/** Recursive definitions (`$defs`) of every input part, lifted to the tool's own schema. */
function inputDefs(definition: OperationDefinition): JsonSchema | undefined {
  const { path, query, body } = definition.input;
  const defs: JsonSchema = {};
  for (const object of [path, query, body === "bytes" ? undefined : body])
    if (object !== undefined) {
      const lifted = jsonSchema(object)["$defs"];
      if (isRecord(lifted)) Object.assign(defs, lifted);
    }
  return Object.keys(defs).length === 0 ? undefined : defs;
}

export type McpTool = {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: {
    readonly type: "object";
    readonly properties: { readonly [name: string]: Json };
    readonly required: readonly string[];
    readonly additionalProperties: false;
    readonly $defs?: { readonly [name: string]: Json };
  };
  readonly annotations: {
    readonly readOnlyHint: boolean;
    readonly destructiveHint?: boolean;
    readonly idempotentHint?: boolean;
  };
};

/** A generated JSON Schema checked as JSON, so MCP libraries typed on JSON values take it as is. */
const asJson = (schema: JsonSchema): { [name: string]: Json } =>
  Object.fromEntries(Object.entries(schema).map(([key, value]) => [key, Json.parse(value)]));

/** The authoring MCP tool for a definition: its path, query and body fields and precondition, flattened. */
export function mcpTool(definition: OperationDefinition & { readonly tool: string }): McpTool {
  const parts = argumentParts(definition);
  const defs = inputDefs(definition);
  return {
    name: definition.tool,
    description: toolDescription(definition),
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: asJson(
        Object.fromEntries(
          parts.map(({ name, schema }) => [
            name,
            { ...schema, description: argumentDescription(definition, name) },
          ]),
        ),
      ),
      required: parts.filter((part) => part.required).map((part) => part.name),
      ...(defs === undefined ? {} : { $defs: asJson(defs) }),
    },
    annotations: {
      readOnlyHint: definition.http.method === "GET",
      ...(definition.name === "createArtifact" ||
      definition.name === "comment" ||
      definition.name === "uploadBlob"
        ? { destructiveHint: false }
        : {}),
      ...(definition.name === "uploadBlob" ||
      definition.name === "comment" ||
      definition.name === "resolveComment"
        ? { idempotentHint: true }
        : {}),
    },
  };
}

/** One MCP arguments object split back into the HTTP parts each schema parses. */
export type SplitArguments = {
  readonly path: Record<string, unknown>;
  readonly query: Record<string, unknown>;
  /** The flattened body fields, or a `bodyArgument` as it came, which the body's schema judges. */
  readonly body: unknown;
  readonly bytes: unknown;
  readonly expected: unknown;
};

export function splitArguments(
  definition: OperationDefinition,
  args: Readonly<Record<string, unknown>>,
): SplitArguments {
  const { path, query, body, bodyArgument } = definition.input;
  const pick = (object: z.ZodObject | undefined) =>
    object === undefined
      ? {}
      : Object.fromEntries(
          Object.keys(object.shape)
            .filter((key) => Object.hasOwn(args, key))
            .map((key) => [key, args[key]]),
        );
  return {
    path: pick(path),
    query: pick(query),
    body:
      body === undefined || body === "bytes"
        ? undefined
        : bodyArgument === undefined
          ? pick(body)
          : args[bodyArgument],
    bytes: args["bytes"],
    expected: args["expectedRevision"],
  };
}

const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** Standard base64 with padding, written here so protocol needs no runtime's btoa. */
export function encodeBase64(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const [a = 0, b = 0, c = 0] = [bytes[i], bytes[i + 1], bytes[i + 2]];
    const n = (a << 16) | (b << 8) | c;
    out += alphabet.charAt((n >> 18) & 63) + alphabet.charAt((n >> 12) & 63);
    out += i + 1 < bytes.length ? alphabet.charAt((n >> 6) & 63) : "=";
    out += i + 2 < bytes.length ? alphabet.charAt(n & 63) : "=";
  }
  return out;
}

/** The bytes of standard base64, or undefined when the text is not base64. */
export function decodeBase64(text: string): Uint8Array | undefined {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(text) || text.length % 4 !== 0) return undefined;
  const padding = text.endsWith("==") ? 2 : text.endsWith("=") ? 1 : 0;
  const out = new Uint8Array((text.length / 4) * 3 - padding);
  let at = 0;
  for (let i = 0; i < text.length; i += 4) {
    const n = [0, 1, 2, 3].reduce(
      (sum, k) => (sum << 6) | Math.max(0, alphabet.indexOf(text[i + k] ?? "=")),
      0,
    );
    for (const shift of [16, 8, 0]) if (at < out.length) out[at++] = (n >> shift) & 255;
  }
  return out;
}

export type McpContent =
  | { readonly type: "text"; readonly text: string }
  | {
      readonly type: "resource";
      readonly resource: { readonly uri: string; readonly mimeType: string; readonly blob: string };
    };

/** A tool result as the authoring /mcp answers it. */
export type McpResult = {
  readonly content: readonly McpContent[];
  readonly structuredContent: Record<string, unknown>;
  readonly isError?: true;
  readonly _meta: Record<string, unknown>;
};

/**
 * An answer as an MCP tool result, the same way for every operation: the status
 * and named headers in `_meta`, a JSON body as structuredContent with the same JSON as text, bytes
 * as one embedded resource, an empty 204 as `{}` and "Done.", and a refusal as `isError` with the
 * sentence as text and the same body as over HTTP.
 */
export function toMcpResult<D extends OperationDefinition>(
  answer: AnswerOf<D>,
  artifact: string | undefined,
): McpResult {
  if (!answer.ok)
    return {
      isError: true,
      content: [{ type: "text", text: answer.error.message }],
      structuredContent: { ...answer.error },
      _meta: { [metaKeys.status]: errorStatus(answer.error.error) },
    };
  const meta: Record<string, unknown> = { [metaKeys.status]: answer.status };
  if ("json" in answer) {
    if (answer.headers !== undefined && Object.keys(answer.headers).length > 0)
      meta[metaKeys.headers] = answer.headers;
    const value: unknown = answer.json;
    // Every JSON success is an object schema, so this guards a definition written wrong.
    if (!isRecord(value)) throw new Error("a JSON success must be an object");
    return {
      content: [{ type: "text", text: JSON.stringify(value) }],
      structuredContent: value,
      _meta: meta,
    };
  }
  if ("bytes" in answer)
    return {
      content: [
        {
          type: "resource",
          resource: {
            uri: `bricole://a/${artifact ?? ""}/blobs/${answer.info.digest}`,
            mimeType: answer.info.type,
            blob: encodeBase64(answer.bytes),
          },
        },
      ],
      structuredContent: { ...answer.info },
      _meta: meta,
    };
  return { content: [{ type: "text", text: "Done." }], structuredContent: {}, _meta: meta };
}
