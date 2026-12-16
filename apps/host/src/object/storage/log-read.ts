import { keptSince, type Retention } from "./log-write";

// Rows come back as SQLite holds them; the runtime decodes them with protocol's LogEntry.

/** `{seq, at, level, message, tool, source, revision}`, newest first, before `beforeSeq` when given, within retention. */
export function selectLogs(
  sql: SqlStorage,
  beforeSeq: number | undefined,
  limit: number,
  now: number,
  retention: Retention,
): Record<string, SqlStorageValue>[] {
  return sql
    .exec(
      `SELECT seq, at, level, message, tool, source, revision FROM logs
       WHERE at >= ? AND (? IS NULL OR seq < ?) ORDER BY seq DESC LIMIT ?`,
      keptSince(retention, now),
      beforeSeq ?? null,
      beforeSeq ?? null,
      limit,
    )
    .toArray();
}
