// The comment store's writes. Every table here is append-only; the schema's triggers
// refuse an update or a delete. The caller runs each inside one transaction with the reads that
// decided it.

/**
 * Takes the artifact's next comment change number. Posts, resolves and reopens draw from this one
 * counter, so a number is never reused and a reopen lands after everything already processed.
 */
export function takeChange(sql: SqlStorage): number {
  const row = sql
    .exec(
      `INSERT INTO comment_counter (id, last) VALUES (1, 1)
       ON CONFLICT (id) DO UPDATE SET last = last + 1 RETURNING last`,
    )
    .one();
  const last = row["last"];
  if (typeof last !== "number") throw new Error("the comment counter is not a number");
  return last;
}

export type CommentRow = {
  readonly seq: number;
  readonly id: string;
  readonly author: string;
  readonly via: string | null;
  readonly revision: number;
  /** Canonical JSON of the target on a thread's first comment; null on a reply. */
  readonly target: string | null;
  readonly inReplyTo: string | null;
  readonly body: string;
  readonly createdAt: string;
};

export function insertComment(sql: SqlStorage, row: CommentRow): void {
  sql.exec(
    `INSERT INTO comments (seq, id, author, via, revision, target, in_reply_to, body, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    row.seq,
    row.id,
    row.author,
    row.via,
    row.revision,
    row.target,
    row.inReplyTo,
    row.body,
    row.createdAt,
  );
}

export type ResolutionRow = {
  readonly seq: number;
  readonly comment: string;
  readonly resolved: boolean;
  readonly actor: string;
  readonly via: string | null;
  readonly at: string;
};

export function insertResolution(sql: SqlStorage, row: ResolutionRow): void {
  sql.exec(
    "INSERT INTO comment_resolutions (seq, comment, resolved, actor, via, at) VALUES (?, ?, ?, ?, ?, ?)",
    row.seq,
    row.comment,
    row.resolved ? 1 : 0,
    row.actor,
    row.via,
    row.at,
  );
}

/** One successful post or resolution, a no-op included, under the actor's own request key. */
export function insertReceipt(
  sql: SqlStorage,
  actor: string,
  requestKey: string,
  request: string,
  comment: string,
): void {
  sql.exec(
    "INSERT INTO comment_receipts (actor, request_key, request, comment) VALUES (?, ?, ?, ?)",
    actor,
    requestKey,
    request,
    comment,
  );
}
