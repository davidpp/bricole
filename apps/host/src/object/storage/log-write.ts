import { second } from "@bricole/protocol/constants";
import type { Limits } from "@bricole/protocol/limits";

// What app code logged, kept in the supervisor's own SQLite, outside the app's database: app code
// adds entries through the runtime and can neither rewrite nor delete them. How much is kept is the
// installation's `retention` limits: the newest logEntries, none older than logAgeSeconds, each
// message cut to logMessageBytes. Entries a page reported are kept apart, the newest
// pageLogEntries: anyone who may view the artifact can report, so a flood of reports replaces
// earlier reports and never what the server logged.

export type Retention = Limits["retention"];

/** The oldest `at` retention still keeps at `now`. */
export const keptSince = (retention: Retention, now: number) =>
  new Date(now - retention.logAgeSeconds * second).toISOString();

const tokenShape = /pat_[A-Za-z0-9_-]{8,}/g;

const marker = "…";
const markerBytes = new TextEncoder().encode(marker).byteLength;

/**
 * A message as stored: anything shaped like a `pat_` token removed, then cut to `messageBytes`
 * without splitting a character, ending in a marker when that leaves room for one. No credential
 * reaches app code, so this is the second line, not the first.
 */
export function storedMessage(message: string, messageBytes: number): string {
  const redacted = message.replace(tokenShape, "pat_[redacted]");
  const bytes = new TextEncoder().encode(redacted);
  if (bytes.byteLength <= messageBytes) return redacted;
  const marked = messageBytes >= markerBytes;
  let cut = new TextDecoder().decode(
    bytes.slice(0, marked ? messageBytes - markerBytes : messageBytes),
  );
  // A cut through a multi-byte character decodes to U+FFFD; drop it.
  if (cut.endsWith("�")) cut = cut.slice(0, -1);
  return marked ? cut + marker : cut;
}

/** A tool's name as stored: redacted like a message and held to MCP's 128 characters. */
export function storedTool(tool: string): string {
  return tool.replace(tokenShape, "pat_[redacted]").slice(0, 128);
}

export type NewLogEntry = {
  readonly at: string;
  readonly level: "debug" | "info" | "log" | "warn" | "error";
  readonly message: string;
  readonly tool?: string | undefined;
  /** Set only for what a viewer's page reported, with the revision it was loaded from. */
  readonly page?: { readonly revision: number } | undefined;
};

/**
 * Appends entries, oldest first, then drops what retention no longer keeps: a lowered retention
 * drops older entries here, at the next write.
 */
export function insertLogs(
  sql: SqlStorage,
  entries: readonly NewLogEntry[],
  now: number,
  retention: Retention,
): void {
  for (const entry of entries)
    sql.exec(
      "INSERT INTO logs (at, level, message, tool, source, revision) VALUES (?, ?, ?, ?, ?, ?)",
      entry.at,
      entry.level,
      storedMessage(entry.message, retention.logMessageBytes),
      entry.tool === undefined ? null : storedTool(entry.tool),
      entry.page === undefined ? null : "page",
      entry.page?.revision ?? null,
    );
  sql.exec("DELETE FROM logs WHERE at < ?", keptSince(retention, now));
  sql.exec(
    `DELETE FROM logs WHERE source IS NULL AND seq <=
     (SELECT seq FROM logs WHERE source IS NULL ORDER BY seq DESC LIMIT 1 OFFSET ?)`,
    retention.logEntries,
  );
  sql.exec(
    `DELETE FROM logs WHERE source = 'page' AND seq <=
     (SELECT seq FROM logs WHERE source = 'page' ORDER BY seq DESC LIMIT 1 OFFSET ?)`,
    retention.pageLogEntries,
  );
}
