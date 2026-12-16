// Rows of the share link and its visits as SQLite holds them; operations/stored-link.ts
// decodes them.

type Row = Record<string, SqlStorageValue>;

function first(cursor: SqlStorageCursor<Row>): Row | undefined {
  const row = cursor.next();
  return row.done ? undefined : row.value;
}

/** The link's row, or undefined while it was never turned on or the artifact is deleted. */
export function selectShareLink(sql: SqlStorage): Row | undefined {
  return first(
    sql.exec(
      `SELECT secret, version, expires_at, password_hash, password_salt, password_iterations,
         password_version FROM share_link WHERE NOT EXISTS (SELECT 1 FROM artifact_deletion)`,
    ),
  );
}

/** A visit by the digest of its cookie on the host origin, or on the artifact's own. */
export function selectVisit(
  sql: SqlStorage,
  cookie: "host" | "origin",
  digest: string,
): Row | undefined {
  const column = cookie === "host" ? "digest" : "origin_digest";
  return first(
    sql.exec(
      `SELECT digest, link_version, password_version, expires_at FROM link_visits WHERE ${column} = ?`,
      digest,
    ),
  );
}

/** `{visit, expires_at}` of an entry ticket. */
export function selectVisitTicket(sql: SqlStorage, digest: string): Row | undefined {
  return first(sql.exec("SELECT visit, expires_at FROM link_tickets WHERE digest = ?", digest));
}

/** `{failures, retry_at, last_at}` of a client's throttle row, or of the artifact's, client '*'. */
export function selectThrottle(sql: SqlStorage, client: string): Row | undefined {
  return first(
    sql.exec("SELECT failures, retry_at, last_at FROM link_throttle WHERE client = ?", client),
  );
}

/**
 * `{ends, throttled}`: the earliest end of a visit or ticket, and the earliest last failure in the
 * throttle, for the alarm's sweep; each null when there is none.
 */
export function selectLinkSweep(sql: SqlStorage): Row | undefined {
  return first(
    sql.exec(
      `SELECT min(at) AS ends, (SELECT min(last_at) FROM link_throttle) AS throttled FROM (
         SELECT expires_at AS at FROM link_visits UNION ALL SELECT expires_at FROM link_tickets)`,
    ),
  );
}
