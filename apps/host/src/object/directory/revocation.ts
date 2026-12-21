import {
  ConnectionId,
  TokenId,
  type ActorId,
  type ActorListing,
  type ConnectionListing,
  type DisabledActor,
  type Result,
} from "@bricole/protocol";
import { actingAs, wouldLeaveNoAdmin } from "./acting";
import { selectActor, selectListedActor } from "./actor-read";
import { connectionColumns } from "./connections";
import { selectLiveSession } from "./credential-read";
import { toActorListing, toConnectionListing } from "./decode";
import type { Acting, CredentialDigest, CredentialEnded, LastAdmin, NotPermitted } from "./rpc";
import type { NoSuchActor } from "./tokens";

// Disconnecting agents and offboarding an actor. A connection or token is revoked by
// a stamp, never deleted, and the finality triggers keep the stamp. Every check that authenticates
// reads these rows on each use, so a revoke or a disable holds from the next request on.

/** The connection is not the actor's: unknown, or another person's. */
export type NoSuchConnection = { readonly error: "no-connection" };

/**
 * Binds now, who revoked it (null for the operator token), the connection and the actor: stamps
 * the actor's connection unless it already is.
 */
export const revokeConnectionStatement = `UPDATE connections SET revoked_at = ?, revoked_by = ?
  WHERE id = ? AND actor = ? AND revoked_at IS NULL`;

/** Binds the connection and the actor: the row as it stands. */
export const actorConnectionQuery = `SELECT ${connectionColumns} FROM connections
  WHERE id = ? AND actor = ?`;

/** Binds now, who revoked them (null for the operator token) and the actor: stamps every live one. */
export const revokeConnectionsStatement = `UPDATE connections SET revoked_at = ?, revoked_by = ?
  WHERE actor = ? AND revoked_at IS NULL RETURNING ${connectionColumns}`;

/** Runs one statement and answers its rows: the Durable Object's SQL, or SQLite in a test. */
export type Run = (
  query: string,
  ...bindings: (string | null)[]
) => Record<string, SqlStorageValue>[];

/**
 * Ends every credential `actor` holds, inside the caller's transaction. Connections and tokens are stamped, connections with the admin who
 * disabled (`by`, null for the operator token), so an enable brings none back. Deleting the sessions also ends their entry tickets and
 * artifact cookies, which each need a live parent session. Publish credentials would stop with the
 * connection, token or session that minted them; they are deleted too, so none outlives the disable
 * even as a row.
 */
export function endCredentials(
  run: Run,
  actor: ActorId,
  now: string,
  by: ActorId | null = null,
): { readonly connections: ConnectionId[]; readonly tokens: TokenId[] } {
  const connections = run(
    `UPDATE connections SET revoked_at = ?, revoked_by = ? WHERE actor = ? AND revoked_at IS NULL
     RETURNING id`,
    now,
    by,
    actor,
  );
  const tokens = run(
    "UPDATE agent_tokens SET revoked_at = ? WHERE actor = ? AND revoked_at IS NULL RETURNING id",
    now,
    actor,
  );
  run("DELETE FROM sessions WHERE actor = ?", actor);
  run("DELETE FROM publish_credentials WHERE actor = ?", actor);
  return {
    connections: connections.map((row) => ConnectionId.parse(row["id"])),
    tokens: tokens.map((row) => TokenId.parse(row["id"])),
  };
}

/** What disabling writes, inside the caller's transaction. A repeat keeps the first disable's time. */
export function disableCascade(
  run: Run,
  actor: ActorId,
  now: string,
  by: ActorId | null = null,
): ReturnType<typeof endCredentials> {
  run("UPDATE actors SET disabled_at = ? WHERE id = ? AND disabled_at IS NULL", now, actor);
  return endCredentials(run, actor, now, by);
}

/** Binds the actor: clears the disable and nothing else. */
export const enableStatement = "UPDATE actors SET disabled_at = NULL WHERE id = ?";

/**
 * Who revokes: the person through their own session, whose digest is checked live in the revoke's
 * transaction, or an admin acting with credentials.manage, checked the same way.
 */
export type Revoker = { readonly session: CredentialDigest } | Acting;

/**
 * The revoked_by to stamp, or `credential-ended` when the revoker's credential has ended since the
 * edge read it: a disconnect sent before a disable must not revoke connections made after an enable.
 */
function revokedBy(
  sql: SqlStorage,
  actor: ActorId,
  by: Revoker,
  now: string,
): Result<ActorId | null, CredentialEnded | NotPermitted> {
  if (!("session" in by)) return actingAs(sql, by, "credentials.manage", now);
  return selectLiveSession(sql, by.session, actor, now) === undefined
    ? { ok: false, error: { error: "credential-ended" } }
    : { ok: true, value: actor };
}

/**
 * Revokes one of `actor`'s connections, by the person (`by` their session) or an admin, and
 * answers it as it now stands. One already revoked keeps its first stamp and is answered the same,
 * so a repeated disconnect is not an error. Another person's or an unknown ID is `no-connection`.
 */
export function revokeConnection(
  storage: DurableObjectStorage,
  actor: ActorId,
  connection: ConnectionId,
  by: Revoker,
): Result<ConnectionListing, NoSuchActor | CredentialEnded | NotPermitted | NoSuchConnection> {
  const { sql } = storage;
  return storage.transactionSync(
    (): Result<
      ConnectionListing,
      NoSuchActor | CredentialEnded | NotPermitted | NoSuchConnection
    > => {
      if (selectActor(sql, actor) === undefined)
        return { ok: false, error: { error: "not-found" } };
      const now = new Date().toISOString();
      const stamp = revokedBy(sql, actor, by, now);
      if (!stamp.ok) return stamp;
      sql.exec(revokeConnectionStatement, now, stamp.value, connection, actor);
      const row = sql.exec(actorConnectionQuery, connection, actor).next();
      return row.done
        ? { ok: false, error: { error: "no-connection" } }
        : { ok: true, value: toConnectionListing(row.value) };
    },
  );
}

/**
 * Revokes every connection `actor` still has, idle ones included, by the person (`by` their
 * session) or an admin, and answers those it revoked now.
 */
export function revokeConnections(
  storage: DurableObjectStorage,
  actor: ActorId,
  by: Revoker,
): Result<ConnectionListing[], NoSuchActor | CredentialEnded | NotPermitted> {
  const { sql } = storage;
  type Revoked = Result<ConnectionListing[], NoSuchActor | CredentialEnded | NotPermitted>;
  return storage.transactionSync((): Revoked => {
    if (selectActor(sql, actor) === undefined) return { ok: false, error: { error: "not-found" } };
    const now = new Date().toISOString();
    const stamp = revokedBy(sql, actor, by, now);
    if (!stamp.ok) return stamp;
    const revoked = sql.exec(revokeConnectionsStatement, now, stamp.value, actor).toArray();
    return { ok: true, value: revoked.map(toConnectionListing) };
  });
}

/**
 * Disables `actor`, as `by` acting with actors.manage: from the
 * next request on, none of its credentials authenticates and no session, connection or token
 * starts for it. Disabling again keeps the first time and finds nothing left to revoke. An actor
 * may not disable the last enabled admin, themselves included; the operator may.
 */
export function disableActor(
  storage: DurableObjectStorage,
  actor: ActorId,
  by: Acting,
): Result<DisabledActor, NoSuchActor | CredentialEnded | NotPermitted | LastAdmin> {
  const { sql } = storage;
  return storage.transactionSync(
    (): Result<DisabledActor, NoSuchActor | CredentialEnded | NotPermitted | LastAdmin> => {
      const now = new Date().toISOString();
      const acting = actingAs(sql, by, "actors.manage", now);
      if (!acting.ok) return acting;
      if (selectActor(sql, actor) === undefined)
        return { ok: false, error: { error: "not-found" } };
      if (wouldLeaveNoAdmin(sql, by, actor)) return { ok: false, error: { error: "last-admin" } };
      const run: Run = (query, ...bindings) => sql.exec(query, ...bindings).toArray();
      const revoked = disableCascade(run, actor, now, acting.value);
      return {
        ok: true,
        value: {
          actor: listed(sql, actor),
          revokedConnections: revoked.connections,
          revokedTokens: revoked.tokens,
        },
      };
    },
  );
}

/**
 * Enables `actor` again, as `by` acting with actors.manage: it may sign in and be issued
 * credentials. Nothing revoked by the disable comes back: its agents reconnect through consent,
 * and an admin issues new tokens.
 */
export function enableActor(
  storage: DurableObjectStorage,
  actor: ActorId,
  by: Acting,
): Result<ActorListing, NoSuchActor | CredentialEnded | NotPermitted> {
  const { sql } = storage;
  return storage.transactionSync(
    (): Result<ActorListing, NoSuchActor | CredentialEnded | NotPermitted> => {
      const acting = actingAs(sql, by, "actors.manage", new Date().toISOString());
      if (!acting.ok) return acting;
      if (selectActor(sql, actor) === undefined)
        return { ok: false, error: { error: "not-found" } };
      sql.exec(enableStatement, actor);
      return { ok: true, value: listed(sql, actor) };
    },
  );
}

function listed(sql: SqlStorage, actor: ActorId): ActorListing {
  const row = selectListedActor(sql, actor);
  if (row === undefined) throw new Error("an actor vanished inside a transaction");
  return toActorListing(row);
}
