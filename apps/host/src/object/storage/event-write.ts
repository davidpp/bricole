// The event log's one write. The table is append-only: its triggers refuse an update or
// a delete. The caller runs it inside the transaction of the change the fact records.

export type EventRow = {
  readonly at: string;
  readonly type: string;
  readonly actor: string;
  readonly via: string | null;
  /** Canonical JSON of the FactCredential. */
  readonly credential: string;
  /** Canonical JSON of the fact type's refs. */
  readonly refs: string;
};

/** Appends one fact under the next sequence number, which it returns: dense, since none is deleted. */
export function insertEvent(sql: SqlStorage, row: EventRow): number {
  return sql
    .exec<{ seq: number }>(
      `INSERT INTO events (seq, at, type, actor, via, credential, refs)
       VALUES ((SELECT coalesce(max(seq), 0) + 1 FROM events), ?, ?, ?, ?, ?, ?)
       RETURNING seq`,
      row.at,
      row.type,
      row.actor,
      row.via,
      row.credential,
      row.refs,
    )
    .one().seq;
}
