import type { ActorId } from "@bricole/protocol";

// The share link's writes. The operation runs each inside the transaction of its
// change and checks the gate first.

/** Turns the link on with a new secret at `version`, creating its row the first time. */
export function putLinkOn(
  sql: SqlStorage,
  link: { readonly secret: string; readonly version: number; readonly expiresAt: string | null },
  by: ActorId,
  at: string,
): void {
  sql.exec(
    `INSERT INTO share_link (singleton, secret, version, expires_at, changed_by, changed_at)
     VALUES (1, ?, ?, ?, ?, ?)
     ON CONFLICT (singleton) DO UPDATE SET secret = excluded.secret, version = excluded.version,
       expires_at = excluded.expires_at, changed_by = excluded.changed_by,
       changed_at = excluded.changed_at`,
    link.secret,
    link.version,
    link.expiresAt,
    by,
    at,
  );
}

export function updateLinkExpiry(
  sql: SqlStorage,
  expiresAt: string | null,
  by: ActorId,
  at: string,
): void {
  sql.exec(
    "UPDATE share_link SET expires_at = ?, changed_by = ?, changed_at = ?",
    expiresAt,
    by,
    at,
  );
}

/** Turns the link off: the secret goes, the version stays, so turning it on again moves past it. */
export function updateLinkOff(sql: SqlStorage, by: ActorId, at: string): void {
  sql.exec("UPDATE share_link SET secret = NULL, changed_by = ?, changed_at = ?", by, at);
}

/** Sets or clears the password and raises its version, which every visit was started at. */
export function updateLinkPassword(
  sql: SqlStorage,
  password: {
    readonly hash: Uint8Array;
    readonly salt: Uint8Array;
    readonly iterations: number;
  } | null,
  by: ActorId,
  at: string,
): void {
  sql.exec(
    `UPDATE share_link SET password_hash = ?, password_salt = ?, password_iterations = ?,
       password_version = password_version + 1, changed_by = ?, changed_at = ?`,
    password?.hash ?? null,
    password?.salt ?? null,
    password?.iterations ?? null,
    by,
    at,
  );
}

/** Ends every visit and its ticket. */
export function deleteVisits(sql: SqlStorage): void {
  sql.exec("DELETE FROM link_tickets");
  sql.exec("DELETE FROM link_visits");
}

export function insertVisit(
  sql: SqlStorage,
  visit: {
    readonly digest: string;
    readonly linkVersion: number;
    readonly passwordVersion: number;
    readonly expiresAt: string;
  },
  at: string,
): void {
  sql.exec(
    `INSERT INTO link_visits (digest, link_version, password_version, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?)`,
    visit.digest,
    visit.linkVersion,
    visit.passwordVersion,
    visit.expiresAt,
    at,
  );
}

/** Ends expired visits, then the oldest live ones until fewer than `keep` remain. */
export function trimVisits(sql: SqlStorage, keep: number, now: string): void {
  sql.exec(
    "DELETE FROM link_tickets WHERE visit IN (SELECT digest FROM link_visits WHERE expires_at <= ?)",
    now,
  );
  sql.exec("DELETE FROM link_visits WHERE expires_at <= ?", now);
  const over = `SELECT digest FROM link_visits ORDER BY created_at, digest
    LIMIT max(0, (SELECT count(*) FROM link_visits) - ?)`;
  sql.exec(`DELETE FROM link_tickets WHERE visit IN (${over})`, keep - 1);
  sql.exec(`DELETE FROM link_visits WHERE digest IN (${over})`, keep - 1);
}

/** The visit's one ticket, replacing any it had. */
export function putVisitTicket(
  sql: SqlStorage,
  digest: string,
  visit: string,
  expiresAt: string,
): void {
  sql.exec("DELETE FROM link_tickets WHERE visit = ?", visit);
  sql.exec(
    "INSERT INTO link_tickets (digest, visit, expires_at) VALUES (?, ?, ?)",
    digest,
    visit,
    expiresAt,
  );
}

export function deleteVisitTicket(sql: SqlStorage, digest: string): void {
  sql.exec("DELETE FROM link_tickets WHERE digest = ?", digest);
}

/** Binds the visit's cookie on the visitor origin, replacing the one it had there. */
export function setVisitOrigin(sql: SqlStorage, visit: string, originDigest: string): void {
  sql.exec("UPDATE link_visits SET origin_digest = ? WHERE digest = ?", originDigest, visit);
}

export function putThrottle(
  sql: SqlStorage,
  client: string,
  row: { readonly failures: number; readonly retryAt: string | null; readonly lastAt: string },
): void {
  sql.exec(
    `INSERT INTO link_throttle (client, failures, retry_at, last_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (client) DO UPDATE SET failures = excluded.failures, retry_at = excluded.retry_at,
       last_at = excluded.last_at`,
    client,
    row.failures,
    row.retryAt,
    row.lastAt,
  );
}

export function deleteThrottle(sql: SqlStorage, client: string): void {
  sql.exec("DELETE FROM link_throttle WHERE client = ?", client);
}

/** Forgets every failed password attempt, the artifact-wide count included. */
export function deleteThrottles(sql: SqlStorage): void {
  sql.exec("DELETE FROM link_throttle");
}

/** Sweeps expired tickets and visits, and throttle rows an hour past `hourAgo`. */
export function sweepLink(sql: SqlStorage, now: string, hourAgo: string): void {
  sql.exec("DELETE FROM link_tickets WHERE expires_at <= ?", now);
  sql.exec(
    "DELETE FROM link_tickets WHERE visit IN (SELECT digest FROM link_visits WHERE expires_at <= ?)",
    now,
  );
  sql.exec("DELETE FROM link_visits WHERE expires_at <= ?", now);
  sql.exec("DELETE FROM link_throttle WHERE last_at <= ?", hourAgo);
}
