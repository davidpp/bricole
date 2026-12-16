import { z } from "zod";
import { ViewPath } from "./comment";
import { pageErrorLimits } from "./constants";
import { Json } from "./events";
import { Revision } from "./ids";

// Read-only views of an artifact's own storage and logs, for whoever may publish it.
// The platform composes every query; there is no caller SQL and no write.

export const TableInfo = z.object({
  name: z.string(),
  columns: z.array(
    z.object({ name: z.string(), type: z.string(), notNull: z.boolean(), primaryKey: z.boolean() }),
  ),
});
export type TableInfo = z.infer<typeof TableInfo>;

export const TableList = z.object({ tables: z.array(TableInfo) });
export type TableList = z.infer<typeof TableList>;

/** A page request: limit 1–100, default 50. The cursor is the runtime's and opaque. */
export const Page = z.object({
  cursor: z.string().min(1).max(1000).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export type Page = z.infer<typeof Page>;

/** One table's rows in a stable order. A BLOB reads as `{"base64": "…"}`. */
export const RowPage = z.object({
  rows: z.array(z.record(z.string(), Json)),
  nextCursor: z.string().nullable(),
});
export type RowPage = z.infer<typeof RowPage>;

export const LogLevel = z.enum(["debug", "info", "log", "warn", "error"]);

/**
 * What app code logged, or an uncaught failure, with the tool whose call made it. An entry with
 * `source: "page"` is an error a viewer's browser reported from the page, with the revision that
 * page was loaded from: a claim from whoever viewed it, unverified, never what the server ran.
 */
export const LogEntry = z.object({
  seq: z.number().int().positive(),
  at: z.iso.datetime(),
  level: LogLevel,
  message: z.string(),
  tool: z.string().optional(),
  source: z.literal("page").optional(),
  revision: Revision.optional(),
});
export type LogEntry = z.infer<typeof LogEntry>;

/** Newest first. */
export const LogPage = z.object({ entries: z.array(LogEntry), nextCursor: z.string().nullable() });
export type LogPage = z.infer<typeof LogPage>;

/**
 * POST /__bricole/errors on the artifact's origin: an uncaught error or unhandled rejection in the
 * page, as the browser SDK reports it. The host stores it as an `error` entry with
 * `source: "page"`.
 */
export const PageErrorReport = z.strictObject({
  revision: Revision,
  kind: z.enum(["error", "rejection"]),
  message: z.string().max(pageErrorLimits.messageChars),
  /** The stack's first lines, as the browser gave them. */
  stack: z.string().max(pageErrorLimits.stackChars).optional(),
  /** The page's path, without its query or fragment. */
  path: ViewPath.optional(),
});
export type PageErrorReport = z.infer<typeof PageErrorReport>;
