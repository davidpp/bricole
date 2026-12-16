// bricole.json: what an app's folder tells this CLI to publish. The host never reads it, so its
// schema lives here, and each field that is also a manifest field reuses the protocol's schema.
// The parser, the help's field list and schema/bricole-1.json all come from this one object.
import {
  Binding,
  BaseRef,
  FilePath,
  Manifest,
  MigrationEntry,
  ServerEntry,
} from "@bricole/protocol";
import { z } from "zod";

export const Config = z.strictObject({
  $schema: z.string().optional().describe("This file's JSON Schema, for an editor; never sent"),
  entry: FilePath.optional().describe(
    "The page served at /, a path in the build; needed unless server or base is set",
  ),
  fallback: FilePath.optional().describe(
    "The page served with 200 for a GET that no file and no server answers",
  ),
  preview: FilePath.optional().describe(
    "A PNG, JPEG or WebP of at most 1 MiB that pictures the app on its card",
  ),
  server: ServerEntry.strict()
    .optional()
    .describe("The server code: main, compatibilityDate, and optional modules and publicPostPaths"),
  bindings: z
    .array(Binding)
    .optional()
    .describe('database (needs server) or live; the schema takes "files", which hosts refuse'),
  migrations: z
    .array(MigrationEntry.shape.path)
    .optional()
    .describe("The .sql files in the build that database applies once each, in this order"),
  mcp: z.boolean().optional().describe("true when server.main answers POST /mcp with app tools"),
  tools: z
    .string()
    .min(1)
    .optional()
    .describe("The JSON tool list the build writes, a path from bricole.json; needs mcp"),
  listing: Manifest.shape.listing.describe(
    "Asks to list the viewer's artifacts, all or by property, once the viewer allows it",
  ),
  skill: FilePath.optional().describe(
    "The file in the build that teaches an agent to use the app over MCP",
  ),
  source: Manifest.shape.source.describe(
    "Provenance the host keeps and returns but never reads: at most 4 KiB of JSON",
  ),
  base: BaseRef.optional().describe(
    "Run on another artifact's app: its artifact, and a revision or a channel",
  ),
});
export type Config = z.infer<typeof Config>;

/** Where an installed bricole keeps the JSON Schema, from the project folder that installed it. */
export const installedSchema = "./node_modules/bricole/schema/bricole-1.json";

/** What `publish --help` says of bricole.json: what a publish needs, then one line per field. */
export const configHelp = [
  "Every publish reads ./bricole.json, which is never published: one JSON object of the fields",
  "below. A publish names entry, or server with main and compatibilityDate, or base, which",
  'supplies both. A page alone needs only {"entry": "index.html"}. Paths are files in <dir>, and',
  "the path in tools starts from bricole.json's folder.",
  ...Object.entries(Config.shape).map(
    ([field, schema]) => `  ${field.padEnd(12)} ${schema.description ?? ""}`,
  ),
  `For an editor, add "$schema": "${installedSchema}".`,
].join("\n");
