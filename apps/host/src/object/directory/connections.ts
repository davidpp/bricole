import { hour, second } from "@bricole/protocol/constants";
import {
  formatId,
  Scope,
  type ActorId,
  type ArtifactId,
  type ConnectionId,
  type ConnectionListing,
  type Result,
} from "@bricole/protocol";
import { actingAs } from "./acting";
import { linkedBy, selectActor } from "./actor-read";
import { selectLiveSession } from "./credential-read";
import { connectionEnd } from "./credential-write";
import { isDisabled, toActor, toConnectionListing } from "./decode";
import type { Acting, ActorRecord, CredentialDigest, CredentialEnded, NotPermitted } from "./rpc";
import type { ActorDisabled, NoSuchActor } from "./tokens";

// Connections: what a person approved an app to do for them, at one resource. The
// edge asks here on every delegated request and the OAuth library's token callback on every
// exchange and refresh, so a stamped connection stops at its next use whatever KV still holds.

/** What a consent records: the client as its document described it, and what was approved. */
export type NewConnection = {
  readonly actor: ActorId;
  readonly managedGoogle: boolean;
  readonly clientId: string;
  readonly clientDomain: string | undefined;
  readonly clientName: string;
  readonly redirectHost: string;
  readonly scopes: readonly Scope[];
  readonly resource: string;
  /** For an artifact's resource, the artifact the person must hold a role on when it is recorded. */
  readonly artifact?: ArtifactId;
  /** The artifact itself let the person in through its workspace access, so they need no grant. */
  readonly admitted?: boolean;
  /** The digest of the session that approved, which must still be live when it is recorded. */
  readonly session: CredentialDigest;
};

/** The person was removed from the artifact before the connection could be recorded. */
export type NotMember = { readonly error: "not-member" };

/** A connection that still works, with its person as the directory knows them now. */
export type LiveConnection = {
  readonly actor: ActorRecord;
  readonly expiresAt: string | null;
  readonly scopes: readonly Scope[];
};

/** What a consent page says of an artifact it would connect to: its title and owners' labels. */
export type ConsentArtifact = {
  readonly title: string;
  readonly owners: readonly string[];
};

/**
 * The person's list reaches back this far from now: `idleSeconds`, lifetimes.oauthRefreshIdleSeconds,
 * which edge/oauth/server.ts configures the library's refresh-token lifetime with, so a grant and
 * the list agree on when one has idled out. last_used_at moves at most once an hour, so a
 * connection used just after its last stamp may work for up to an hour past its stamp plus the
 * idle lifetime: the extra hour keeps it listed, and so disconnectable, while it can still work.
 * The window is read now, while the library stamps a grant's end when it issues: lowering the
 * lifetime unlists a connection idle past the new one that still works until its stamped end.
 */
export const connectionListWindowMs = (idleSeconds: number) => idleSeconds * second + hour;

export const connectionColumns = `id, client_id, client_domain, client_name, redirect_host, scopes,
  resource, created_at, last_used_at, revoked_at, revoked_by`;

/**
 * Binds actor, the window's start and now: the person's connections that are unrevoked and were used,
 * or created if never used, since then, oldest first. A grant idled out in the OAuth library does
 * not show as connected.
 */
export const connectedQuery = `SELECT ${connectionColumns} FROM connections
  WHERE actor = ? AND revoked_at IS NULL AND coalesce(last_used_at, created_at) > ?
    AND (expires_at IS NULL OR expires_at > ?)
  ORDER BY created_at, id`;

/** Binds actor: every connection the actor ever had, revoked ones included, oldest first. */
export const everyConnectionQuery = `SELECT ${connectionColumns} FROM connections
  WHERE actor = ? ORDER BY created_at, id`;

export const insertConnection = `INSERT INTO connections
  (id, actor, client_id, client_domain, client_name, redirect_host, scopes, resource, created_at, expires_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

/** Binds id, actor, resource and now: a live connection and its enabled person. */
export const liveConnectionQuery = `SELECT a.id, a.label, a.host_role, c.scopes, c.expires_at
  FROM connections c JOIN actors a ON a.id = c.actor AND a.disabled_at IS NULL
  WHERE c.id = ? AND c.actor = ? AND c.resource = ? AND c.revoked_at IS NULL
    AND (c.expires_at IS NULL OR c.expires_at > ?)`;

/** Binds now, id, and the time an hour before now: last-used moves at most once an hour. */
export const touchConnection = `UPDATE connections SET last_used_at = ?
  WHERE id = ? AND (last_used_at IS NULL OR last_used_at <= ?)`;

/**
 * Binds the artifact, then the asking actor: `{title, owners}` from the listing index, owners a
 * JSON array of labels, only while that actor holds a role there. A person without a grant learns
 * nothing of the artifact, and its owners are read only for a row that passed.
 */
const consentColumns = `SELECT d.title,
    (SELECT json_group_array(o.label) FROM (
      SELECT a.label FROM memberships w JOIN actors a ON a.id = w.actor
      WHERE w.artifact = d.id AND w.role = 'owner' ORDER BY w.seq, w.actor) o) AS owners
  FROM artifacts d`;
export const consentArtifactQuery = `${consentColumns}
  JOIN memberships m ON m.artifact = d.id AND m.actor = ? AND m.role IS NOT NULL
  WHERE d.id = ?`;

/** Binds the artifact: the same row for someone the artifact itself admits without a grant. */
export const admittedArtifactQuery = `${consentColumns} WHERE d.id = ?`;

/** Binds the handle's digest and now: a row back means this answer is the one decision. */
export const decideConsentStatement = `INSERT INTO consent_decisions (digest, decided_at)
  VALUES (?, ?) ON CONFLICT (digest) DO NOTHING RETURNING digest`;

/** Binds the artifact and the actor: a row while the actor holds a role there. */
export const membershipQuery =
  "SELECT 1 AS held FROM memberships WHERE artifact = ? AND actor = ? AND role IS NOT NULL";

/**
 * Records one approval under a fresh `con_` ID. Each consent is its own connection. The person
 * must be enabled, the session that approved still live, and, for an artifact's resource, the
 * person must hold a role there unless the artifact itself admitted them, all checked in the same transaction as the insert. So a disable,
 * a sign-out or a removal landing after the consent page's check leaves no connection behind, even
 * when an enable follows: the disable deleted the session. An actor of `organizationIssuer` gets no
 * connection, which would outlive the short session that approved it.
 */
export function recordConnection(
  storage: DurableObjectStorage,
  connection: NewConnection,
  organizationIssuer?: string,
): Result<ConnectionId, NoSuchActor | ActorDisabled | CredentialEnded | NotMember> {
  const { sql } = storage;
  return storage.transactionSync(
    (): Result<ConnectionId, NoSuchActor | ActorDisabled | CredentialEnded | NotMember> => {
      const person = selectActor(sql, connection.actor);
      if (person === undefined) return { ok: false, error: { error: "not-found" } };
      if (isDisabled(person)) return { ok: false, error: { error: "disabled" } };
      if (linkedBy(sql, connection.actor, organizationIssuer))
        return { ok: false, error: { error: "credential-ended" } };
      const issued = new Date();
      const now = issued.toISOString();
      if (selectLiveSession(sql, connection.session, connection.actor, now) === undefined)
        return { ok: false, error: { error: "credential-ended" } };
      if (
        connection.artifact !== undefined &&
        connection.admitted !== true &&
        sql.exec(membershipQuery, connection.artifact, connection.actor).next().done
      )
        return { ok: false, error: { error: "not-member" } };
      const id = formatId("con", crypto.getRandomValues(new Uint8Array(26)));
      sql.exec(
        insertConnection,
        id,
        connection.actor,
        connection.clientId,
        connection.clientDomain ?? null,
        connection.clientName,
        connection.redirectHost,
        connection.scopes.join(" "),
        connection.resource,
        now,
        connectionEnd(issued, connection.managedGoogle),
      );
      return { ok: true, value: id };
    },
  );
}

/**
 * The connection's person and approved scopes while it is unrevoked, belongs to `actor` and was
 * approved for `resource`; undefined otherwise. Marks it used, at most once an hour.
 */
export function liveConnection(
  storage: DurableObjectStorage,
  id: ConnectionId,
  actor: ActorId,
  resource: string,
): LiveConnection | undefined {
  const { sql } = storage;
  const now = Date.now();
  const row = sql
    .exec(liveConnectionQuery, id, actor, resource, new Date(now).toISOString())
    .next();
  if (row.done) return undefined;
  const expiresAt = row.value["expires_at"];
  if (expiresAt !== null && typeof expiresAt !== "string") return undefined;
  sql.exec(touchConnection, new Date(now).toISOString(), id, new Date(now - hour).toISOString());
  const record = toActor(row.value);
  if (record === undefined) return undefined;
  return { actor: record, expiresAt, scopes: scopesOf(row.value["scopes"]) };
}

/** Stored scopes parsed: a stored scope this code does not know is corrupt storage, so it throws. */
function scopesOf(value: SqlStorageValue | undefined): Scope[] {
  if (typeof value !== "string") throw new Error("a connection has unreadable scopes");
  return value === "" ? [] : value.split(" ").map((scope) => Scope.parse(scope));
}

/** The person's live connections, oldest first: unrevoked and not idled out. Never a token. */
export function listConnections(
  storage: DurableObjectStorage,
  actor: ActorId,
  idleSeconds: number,
): ConnectionListing[] {
  const now = Date.now();
  const since = new Date(now - connectionListWindowMs(idleSeconds)).toISOString();
  return storage.sql
    .exec(connectedQuery, actor, since, new Date(now).toISOString())
    .toArray()
    .map(toConnectionListing);
}

/**
 * Every connection of `actor`, revoked ones included: the audit view, as `by` acting with
 * credentials.manage, checked in the read's transaction.
 */
export function listAllConnections(
  storage: DurableObjectStorage,
  actor: ActorId,
  by: Acting,
): Result<ConnectionListing[], NoSuchActor | CredentialEnded | NotPermitted> {
  const { sql } = storage;
  return storage.transactionSync(
    (): Result<ConnectionListing[], NoSuchActor | CredentialEnded | NotPermitted> => {
      const acting = actingAs(sql, by, "credentials.manage", new Date().toISOString());
      if (!acting.ok) return acting;
      if (selectActor(sql, actor) === undefined)
        return { ok: false, error: { error: "not-found" } };
      return {
        ok: true,
        value: sql.exec(everyConnectionQuery, actor).toArray().map(toConnectionListing),
      };
    },
  );
}

/**
 * The artifact as its listing row shows it to `viewer`, or undefined when the directory has none
 * or `viewer` holds no role there. The index holds grants only, so `admitted` says the artifact
 * itself has just let the viewer in through its workspace access.
 */
export function consentArtifact(
  storage: DurableObjectStorage,
  artifact: ArtifactId,
  viewer: ActorId,
  admitted = false,
): ConsentArtifact | undefined {
  const row = admitted
    ? storage.sql.exec(admittedArtifactQuery, artifact).next()
    : storage.sql.exec(consentArtifactQuery, viewer, artifact).next();
  if (row.done) return undefined;
  const { title, owners } = row.value;
  if (typeof title !== "string" || typeof owners !== "string")
    throw new Error(`artifact ${artifact} has an unreadable listing row`);
  return { title, owners: JSON.parse(owners) as string[] };
}

/**
 * Takes the one decision on a consent handle, by its digest: true for the first answer, false for
 * any other, in one transaction. Decisions past an hour are dropped, since a handle lives ten
 * minutes.
 */
export function decideConsent(storage: DurableObjectStorage, digest: CredentialDigest): boolean {
  const { sql } = storage;
  return storage.transactionSync(() => {
    const now = Date.now();
    sql.exec(
      "DELETE FROM consent_decisions WHERE decided_at <= ?",
      new Date(now - hour).toISOString(),
    );
    return !sql.exec(decideConsentStatement, digest, new Date(now).toISOString()).next().done;
  });
}
