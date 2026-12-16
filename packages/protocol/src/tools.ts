import { z } from "zod";
import { metaKeys } from "./constants";
import { fixed } from "./limits";
import { Revision } from "./ids";
import { Action, utf8Length } from "./primitives";

// An artifact's own tools, which its code defines and the platform gates by the action each one
// declares. The platform answers tools/list from this registry and forwards only
// tools/call to app code.

/** MCP's tool name rule: 1–128 of A–Z a–z 0–9 _ - . */
export const ToolName = z
  .string()
  .regex(/^[A-Za-z0-9_.-]{1,128}$/, "1 to 128 of A–Z a–z 0–9 _ - .");

/**
 * A JSON Schema whose top-level type is `object`, the only kind MCP takes as a tool's input or
 * output schema. Accepted as the app published it, never rewritten, so tools/list answers it as is.
 */
export type ObjectSchema = { type: "object"; [keyword: string]: unknown };
const ObjectSchema = z.custom<ObjectSchema>(
  (value) =>
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    (value as { type?: unknown }).type === "object",
);

/** One validated tool, in the order tools/list gave it, stored with its revision. */
export const ToolEntry = z.object({
  name: ToolName,
  title: z.string().optional(),
  description: z.string(),
  inputSchema: ObjectSchema,
  outputSchema: ObjectSchema.optional(),
  /** What a caller needs to see and call it. Required: no default could be safe both ways. */
  action: Action,
  /**
   * Set from `_meta["bricole/pages"]`: another artifact's page may call this tool as its viewer,
   * through the shell. Only a read tool may set it.
   */
  pages: z.literal(true).optional(),
  /** The tool's `_meta` keys outside the platform's `bricole/` namespace, as the app sent them. */
  meta: z.record(z.string(), z.unknown()).optional(),
});
export type ToolEntry = z.infer<typeof ToolEntry>;

/**
 * The actions that make a tool a read tool: `data.read` for one that reads the app's records, and
 * `artifact.read`, which registries published before `data.read` existed declare for theirs and
 * keep declaring after a rollback. Only a read tool may set bricole/pages, and its calls go
 * unrecorded. Other read-only actions, such as `comments.read`, stay out.
 */
export const readToolActions: ReadonlySet<Action> = new Set(["artifact.read", "data.read"]);

/** At most fixed.registryTools, 100, tools, each named once. */
export const ToolRegistry = z
  .array(ToolEntry)
  .max(fixed.registryTools.value)
  .refine((tools) => new Set(tools.map((tool) => tool.name)).size === tools.length, {
    message: "each tool is named once",
  });
export type ToolRegistry = z.infer<typeof ToolRegistry>;

/** Why a tool list was refused at publish. */
export const ToolIssue = z.object({
  tool: z.string().optional(),
  rule: z.string(),
  message: z.string(),
});
export type ToolIssue = z.infer<typeof ToolIssue>;

/**
 * A build-time tool list as the manifest carries it: any list of objects. Its entries are judged
 * at publish step 8 by `toolIssues`, so a broken one answers 422 tools-invalid with its issues
 * rather than 400 at the wire.
 */
export const ToolList = z.array(z.record(z.string(), z.unknown()));

const entryRules = [
  ["name", "name", "a name of 1 to 128 of A–Z a–z 0–9 _ - ."],
  ["description", "description", "a description, as text"],
  ["title", "title", "a title, as text, when there is one"],
  ["inputSchema", "inputSchema", 'an object inputSchema, {"type": "object", …}'],
  [
    "outputSchema",
    "outputSchema",
    'an object outputSchema, {"type": "object", …}, when there is one',
  ],
  ["action", "action", "a bricole/action the platform defines, such as data.read or data.write"],
  ["pages", "pages", '_meta["bricole/pages"] as true or false, when it has one'],
  ["meta", "meta", "its own _meta keys as JSON values"],
] as const;

/** The most a tool's own `_meta` may weigh, serialized. */
export const toolMetaBytes = 1024;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * A tool as an app's tools/list or a build-time list gives it, as the registry holds it: its MCP
 * fields, its action from `_meta["bricole/action"]` (or a build-time list's own `action`),
 * `pages` from `_meta["bricole/pages"]`, and the rest of `_meta` outside `bricole/` as `meta`.
 * Anything else is dropped. Not a tool object, it is returned as is, for toolIssues to name.
 */
export function toolEntryOf(tool: unknown): unknown {
  if (!isRecord(tool)) return tool;
  const sent = isRecord(tool["_meta"]) ? tool["_meta"] : {};
  const entry: Record<string, unknown> = {};
  for (const field of ["name", "title", "description", "inputSchema", "outputSchema"])
    if (tool[field] !== undefined) entry[field] = tool[field];
  const action = sent[metaKeys.action] ?? tool["action"];
  if (action !== undefined) entry["action"] = action;
  const pages = sent[metaKeys.pages];
  // false is the same as leaving it out; any other value is kept for toolIssues to refuse.
  if (pages !== undefined && pages !== false) entry["pages"] = pages;
  const own = Object.entries(sent).filter(([key]) => !key.startsWith("bricole/"));
  if (own.length > 0) entry["meta"] = Object.fromEntries(own);
  return entry;
}

/**
 * Every rule a whole tool list must meet, in order, or [] when it is a valid registry:
 * at most 100 tools, each named by MCP's rule and once, with an object input schema, an object
 * output schema when it has one, and an action; `bricole/pages` only on a read tool (readToolActions), and
 * its own `_meta` at most 1 KiB. Each tool is judged as toolEntryOf holds it.
 */
export function toolIssues(listed: readonly unknown[]): ToolIssue[] {
  const tools = listed.map(toolEntryOf);
  const issues: ToolIssue[] = [];
  if (tools.length > fixed.registryTools.value)
    issues.push({
      rule: "count",
      message: `A registry holds at most ${fixed.registryTools.value} tools; this one has ${tools.length}.`,
    });
  const seen = new Set<string>();
  tools.forEach((tool, index) => {
    const name =
      typeof tool === "object" && tool !== null && "name" in tool && typeof tool.name === "string"
        ? tool.name
        : undefined;
    const at = name === undefined ? {} : { tool: name };
    const parsed = ToolEntry.safeParse(tool);
    if (!parsed.success) {
      const failed = new Set(parsed.error.issues.map((issue) => String(issue.path[0] ?? "")));
      for (const [field, rule, needs] of entryRules)
        if (failed.has(field))
          issues.push({
            ...at,
            rule,
            message: `Tool ${name ?? `at position ${index}`} needs ${needs}.`,
          });
      if (![...failed].some((field) => entryRules.some(([known]) => known === field)))
        issues.push({
          ...at,
          rule: "shape",
          message: `Tool at position ${index} is not a tool object.`,
        });
    }
    if (parsed.success) {
      const { pages, action, meta } = parsed.data;
      if (pages === true && !readToolActions.has(action))
        issues.push({
          ...at,
          rule: "pages",
          message: `Tool ${name} sets bricole/pages, which only a data.read or artifact.read tool may set; its action is ${action}.`,
        });
      if (meta !== undefined) {
        const bytes = utf8Length(JSON.stringify(meta));
        if (bytes > toolMetaBytes)
          issues.push({
            ...at,
            rule: "meta",
            message: `Tool ${name}'s own _meta is ${bytes} bytes; it may weigh at most ${toolMetaBytes}.`,
          });
      }
    }
    if (name !== undefined) {
      if (seen.has(name))
        issues.push({ tool: name, rule: "unique", message: `Tool ${name} is listed twice.` });
      seen.add(name);
    }
  });
  return issues;
}

/**
 * A tool list as an app's tools/list or a build-time list gives it, as the registry to store, or
 * every rule it breaks: each tool normalized once, by toolEntryOf, then judged by toolIssues.
 */
export function toolRegistryOf(
  listed: readonly unknown[],
): { ok: true; value: ToolRegistry } | { ok: false; error: ToolIssue[] } {
  const issues = toolIssues(listed);
  return issues.length > 0
    ? { ok: false, error: issues }
    : { ok: true, value: ToolRegistry.parse(listed.map(toolEntryOf)) };
}

/** A tool call answered over HTTP (`POST /a/{id}/tools/{name}`): the MCP result's content. */
export const ToolCallAnswer = z.object({
  content: z.array(z.record(z.string(), z.unknown())),
  structuredContent: z.record(z.string(), z.unknown()).optional(),
});
export type ToolCallAnswer = z.infer<typeof ToolCallAnswer>;

/** A tool's answer as its code sent it, with the revision that ran it. */
export const ToolCalled = ToolCallAnswer.extend({ revision: Revision });
export type ToolCalled = z.infer<typeof ToolCalled>;
