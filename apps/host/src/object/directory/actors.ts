import {
  formatId,
  type ActorId,
  type ActorListing,
  type HostRole,
  type NamedActor,
  type Result,
} from "@bricole/protocol";
import { hostRoleActions } from "../../domain/actions";
import { actingAs, wouldLeaveNoAdmin } from "./acting";
import {
  linkedBy,
  selectAccessLink,
  selectActor,
  selectActorListing,
  selectListedActor,
  selectNamed,
} from "./actor-read";
import {
  grantCreate,
  insertAccessLink,
  keepLinkEmail,
  insertActor,
  setHostRole as storeHostRole,
} from "./actor-write";
import { selectLiveSession } from "./credential-read";
import { toActor, toActorListing, toNamedActor } from "./decode";
import type {
  Acting,
  ActorRecord,
  CredentialDigest,
  CredentialEnded,
  LastAdmin,
  NotPermitted,
  SetupClosed,
} from "./rpc";
import type { NoSuchActor } from "./tokens";

// Actors and their Access links: one ID per actor, the same on every
// artifact of the host, never reused or deleted.

const newActorId = () => formatId("act", crypto.getRandomValues(new Uint8Array(26)));

const asActor = (id: ActorId, label: string, hostRole: HostRole): ActorRecord => ({
  id,
  label,
  hostRole,
  canCreate: hostRoleActions[hostRole].has("artifacts.create"),
});

/** Creates an actor with no grants and no credentials, as `by` acting with actors.manage. */
export function createActor(
  storage: DurableObjectStorage,
  label: string,
  hostRole: HostRole,
  by: Acting,
): Result<ActorRecord, CredentialEnded | NotPermitted> {
  const { sql } = storage;
  return storage.transactionSync((): Result<ActorRecord, CredentialEnded | NotPermitted> => {
    const now = new Date().toISOString();
    const acting = actingAs(sql, by, "actors.manage", now);
    if (!acting.ok) return acting;
    const actor = asActor(newActorId(), label, hostRole);
    insertActor(sql, actor, now);
    if (hostRole === "admin") closeSetup(sql, null, now);
    return { ok: true, value: actor };
  });
}

/**
 * Replaces `actor`'s host role, as `by` acting with actors.manage, and answers the actor as listed
 * now. It holds from the actor's next request: every gate reads the role live. An actor may not
 * demote the last enabled admin; the operator may. An actor of `organizationIssuer` takes its role
 * from the organization at each sign-in, so nobody changes it here.
 */
export function setHostRole(
  storage: DurableObjectStorage,
  actor: ActorId,
  role: HostRole,
  by: Acting,
  organizationIssuer?: string,
): Result<ActorListing, NoSuchActor | CredentialEnded | NotPermitted | LastAdmin> {
  const { sql } = storage;
  return storage.transactionSync(
    (): Result<ActorListing, NoSuchActor | CredentialEnded | NotPermitted | LastAdmin> => {
      const now = new Date().toISOString();
      const acting = actingAs(sql, by, "actors.manage", now);
      if (!acting.ok) return acting;
      if (selectActor(sql, actor) === undefined)
        return { ok: false, error: { error: "not-found" } };
      if (linkedBy(sql, actor, organizationIssuer))
        return { ok: false, error: { error: "not-permitted" } };
      if (role !== "admin" && wouldLeaveNoAdmin(sql, by, actor))
        return { ok: false, error: { error: "last-admin" } };
      storeHostRole(sql, actor, role);
      if (role === "admin") closeSetup(sql, null, now);
      const row = selectListedActor(sql, actor);
      if (row === undefined) throw new Error("an actor vanished inside a transaction");
      return { ok: true, value: toActorListing(row) };
    },
  );
}

export function findActor(storage: DurableObjectStorage, id: ActorId): ActorRecord | undefined {
  return toActor(selectActor(storage.sql, id));
}

export function named(storage: DurableObjectStorage, ids: readonly ActorId[]): NamedActor[] {
  return selectNamed(storage.sql, ids).map(toNamedActor);
}

/** Every actor, oldest first, as `by` acting with actors.manage, checked in the read's transaction. */
export function listActors(
  storage: DurableObjectStorage,
  by: Acting,
): Result<ActorListing[], CredentialEnded | NotPermitted> {
  const { sql } = storage;
  return storage.transactionSync((): Result<ActorListing[], CredentialEnded | NotPermitted> => {
    const acting = actingAs(sql, by, "actors.manage", new Date().toISOString());
    if (!acting.ok) return acting;
    return { ok: true, value: selectActorListing(sql).map(toActorListing) };
  });
}

/**
 * The actor linked to this Access identity, created on first sign-in with no grants. `label` names
 * a new actor only; a returning actor keeps its label. `creator`, when true, lifts a member to the
 * creator host role, new or returning: a grant made at sign-in, never taken back here, so an actor
 * stays a creator after its email leaves the CREATORS list, and an admin stays an admin.
 * The "initial" default applies only to a new actor: changing a workspace's default role or
 * demoting a creator must not raise a returning member.
 * `verifiedEmail`, the address the provider proved on this sign-in, is kept on the link, which
 * keeps an email sign-in's address able to ask for a code whatever the admission entries say.
 */
export function linkAccess(
  storage: DurableObjectStorage,
  issuer: string,
  subject: string,
  label: string,
  creator: boolean | "initial" = false,
  verifiedEmail?: string,
): ActorRecord {
  const { sql } = storage;
  const email = verifiedEmail?.trim().toLowerCase() ?? null;
  return storage.transactionSync((): ActorRecord => {
    const linked = toActor(selectAccessLink(sql, issuer, subject));
    if (linked !== undefined) {
      if (email !== null) keepLinkEmail(sql, issuer, subject, email);
      if (creator !== true || linked.hostRole !== "member") return linked;
      grantCreate(sql, linked.id);
      return asActor(linked.id, linked.label, "creator");
    }
    const now = new Date().toISOString();
    const created = asActor(newActorId(), label, creator ? "creator" : "member");
    insertActor(sql, created, now);
    insertAccessLink(sql, issuer, subject, created.id, now, email);
    return created;
  });
}

// The first-admin claim. The bootstrap row is written once the host has an admin,
// however it got one, and never removed: the setup code then claims nothing, even after every
// admin is demoted or disabled. Recovery from there is the operator token's.

/**
 * Closes the first-admin claim for good, unless it already is: the host has had an admin, or an
 * organization decides its roles. `by` is the claimant, if any.
 */
export function closeSetup(sql: SqlStorage, by: ActorId | null, now: string): void {
  sql.exec(
    "INSERT OR IGNORE INTO bootstrap (id, claimed_by, claimed_at) VALUES (1, ?, ?)",
    by,
    now,
  );
}

/** Whether the host has had an admin, so /setup is closed for good. */
export function setupClosed(storage: DurableObjectStorage): boolean {
  return !storage.sql.exec("SELECT 1 FROM bootstrap").next().done;
}

/** Called only inside a transaction that established a live session for this enabled actor. */
export function bootstrapAdmin(
  storage: DurableObjectStorage,
  actor: ActorId,
  now: string,
): ActorRecord | undefined {
  if (setupClosed(storage)) return undefined;
  storeHostRole(storage.sql, actor, "admin");
  closeSetup(storage.sql, actor, now);
  const claimed = toActor(selectActor(storage.sql, actor));
  if (claimed === undefined) throw new Error("an actor vanished inside a transaction");
  return claimed;
}

/**
 * Makes `actor` the host's first admin, for the person whose setup code the edge has checked. The
 * session that sent the code must still be live and its actor enabled, checked again in this
 * transaction, and the host must never have had an admin. Role and marker are written together.
 */
export function claimFirstAdmin(
  storage: DurableObjectStorage,
  actor: ActorId,
  session: CredentialDigest,
): Result<ActorRecord, CredentialEnded | SetupClosed> {
  const { sql } = storage;
  return storage.transactionSync((): Result<ActorRecord, CredentialEnded | SetupClosed> => {
    const now = new Date().toISOString();
    if (selectLiveSession(sql, session, actor, now) === undefined)
      return { ok: false, error: { error: "credential-ended" } };
    const claimed = bootstrapAdmin(storage, actor, now);
    if (claimed === undefined) return { ok: false, error: { error: "setup-closed" } };
    return { ok: true, value: claimed };
  });
}
