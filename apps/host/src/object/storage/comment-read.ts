// Rows come back as SQLite holds them; operations/stored-comments.ts decodes them.

/**
 * Each comment with what the feed derives for it: `changed` (a reply's seq; on a thread's first
 * comment, its seq or its latest resolution's, whichever is later), its own latest resolution, its
 * thread's current state, and its author's current role, null once the grant is gone. A left join,
 * so a removed author's comments stay listed.
 */
const commentsWithState = `
WITH latest AS (
  SELECT r.comment, r.seq, r.resolved, r.actor, r.via, r.at
  FROM comment_resolutions r
  WHERE r.seq = (SELECT MAX(seq) FROM comment_resolutions WHERE comment = r.comment)
)
SELECT c.seq, c.id, c.author, c.via, c.revision, c.target, c.in_reply_to, c.body, c.created_at,
  g.role AS author_role,
  CASE WHEN c.in_reply_to IS NULL THEN MAX(c.seq, COALESCE(own.seq, 0)) ELSE c.seq END AS changed,
  own.seq AS resolution_seq, own.resolved AS resolved, own.actor AS resolved_by,
  own.via AS resolved_via, own.at AS resolved_at,
  COALESCE(thread.resolved, 0) AS thread_resolved
FROM comments c
LEFT JOIN grants g ON g.actor = c.author
LEFT JOIN latest own ON own.comment = c.id
LEFT JOIN latest thread ON thread.comment = COALESCE(c.in_reply_to, c.id)`;

/** One comment by its ID, with its derived fields. */
export function selectComment(
  sql: SqlStorage,
  id: string,
): Record<string, SqlStorageValue> | undefined {
  const row = sql.exec(`SELECT * FROM (${commentsWithState}) WHERE id = ?`, id).next();
  return row.done ? undefined : row.value;
}

/**
 * The feed: every comment whose `changed` is after `after`, in `changed` order, at most `limit`.
 * `resolved` filters by the thread's current state; undefined lists every thread. A comment
 * changes only by a post after `after` or a resolution after it, which bounds the scan.
 */
export function selectFeed(
  sql: SqlStorage,
  after: number,
  limit: number,
  resolved: boolean | undefined,
): Record<string, SqlStorageValue>[] {
  return sql
    .exec(
      `SELECT * FROM (${commentsWithState})
       WHERE changed > ? AND (? IS NULL OR thread_resolved = ?)
         AND (seq > ? OR id IN (SELECT comment FROM comment_resolutions WHERE seq > ?))
       ORDER BY changed LIMIT ?`,
      after,
      resolved === undefined ? null : Number(resolved),
      resolved === undefined ? null : Number(resolved),
      after,
      after,
      limit,
    )
    .toArray();
}

/** `{request, comment}` of the actor's receipt under this key. */
export function selectReceipt(
  sql: SqlStorage,
  actor: string,
  requestKey: string,
): Record<string, SqlStorageValue> | undefined {
  const row = sql
    .exec(
      "SELECT request, comment FROM comment_receipts WHERE actor = ? AND request_key = ?",
      actor,
      requestKey,
    )
    .next();
  return row.done ? undefined : row.value;
}

/** Whether the revision exists on this artifact; it need not be the head. */
export function hasRevision(sql: SqlStorage, revision: number): boolean {
  return !sql.exec("SELECT 1 FROM revisions WHERE revision = ?", revision).next().done;
}
