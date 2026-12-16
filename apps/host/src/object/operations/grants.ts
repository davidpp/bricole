import { retryMs } from "../wake";
import type { ActorId, Grant, Result, Role } from "@bricole/protocol";
import { decideArtifact } from "../../domain/gate";
import type { DueWork, ObjectContext } from "../context";
import { endStreamsOf } from "../live/subscriber";
import type { ActorCaller, Denied } from "../rpc";
import { insertCatalogUpdate } from "../storage/catalog-update-write";
import { clearRemoval, deleteReservedGrant, markRemoval } from "../storage/grant-write";
import { joinedAt, readHead, roleOf } from "./stored";
import { attributionOf, encodeAttribution, recordFact } from "./stored-events";
import {
  grantOf,
  pendingRemovals,
  standingOwners,
  writeGrantedRole,
  type PendingRemoval,
} from "./stored-grants";

// Grants and their deny-first removal. A grant change commits in the object, and its
// listing row follows through the outbox. A removal takes the listing row down first and ends access
// only once the directory acknowledges, so lost access never shows in a list.

/** Why a grant change was refused, past the gate. The edge says each in a sentence. */
export type GrantRefusal =
  /** The target is not an actor in the directory. */
  | { readonly error: "no-such-actor" }
  /** No owner would remain. */
  | { readonly error: "last-owner" }
  /** A removal of the target is in progress. */
  | { readonly error: "in-progress" };

export type GrantInput = { readonly target: ActorId; readonly role: Role };
export type GrantResult = Result<Grant, Denied | GrantRefusal>;

const decide = (sql: SqlStorage, caller: ActorCaller) =>
  decideArtifact("grants.manage", roleOf(sql, caller), caller.credential, []);

/** Gives an actor a role, replacing any it had; owner included, as long as one owner remains. */
export async function grant(
  context: ObjectContext,
  caller: ActorCaller,
  { target, role }: GrantInput,
): Promise<GrantResult> {
  const { storage } = context;
  const { sql } = storage;
  // The gate first, so a caller who may not share learns nothing of who exists.
  const allowed = decide(sql, caller);
  if (!allowed.ok) return allowed;
  if ((await context.directory.actor(target)) === undefined)
    return { ok: false, error: { error: "no-such-actor" } };
  // Decided again with the write: the caller's own grant may have changed during the lookup.
  const result = storage.transactionSync((): GrantResult => {
    const decision = decide(sql, caller);
    if (!decision.ok) return decision;
    const current = grantOf(sql, target);
    if (current?.removalSeq !== undefined) return { ok: false, error: { error: "in-progress" } };
    if (current?.role === role) return { ok: true, value: { actor: target, role } };
    if (current?.role === "owner" && standingOwners(sql, target) === 0)
      return { ok: false, error: { error: "last-owner" } };
    writeGrantedRole(sql, attributionOf(caller), target, role);
    return { ok: true, value: { actor: target, role } };
  });
  if (result.ok) await context.wake();
  return result;
}

/** Why a removal was refused, past the gate, or did not happen. */
export type RemovalRefusal =
  /** The target holds no grant here. */
  | { readonly error: "no-grant" }
  | { readonly error: "last-owner" }
  | { readonly error: "in-progress" }
  /** The directory did not acknowledge: access never ended, and the listing is being restored. */
  | { readonly error: "not-removed" };

export type RemoveGrantInput = { readonly target: ActorId };
export type RemoveGrantResult = Result<void, Denied | RemovalRefusal>;

// The removals a request of this instance is carrying through, by tombstone sequence number. A
// marked removal outside it has no request waiting, so the alarm completes it.
const carrying = new WeakMap<DurableObjectState, Set<number>>();

function inFlight(context: ObjectContext): Set<number> {
  let running = carrying.get(context.state);
  if (running === undefined) carrying.set(context.state, (running = new Set()));
  return running;
}

// How long step 2 waits for the directory before cancelling. Its answer is then unknown, which
// the restoring update covers.
const tombstoneTimeoutMs = 10_000;

/** Step 2: the directory takes the actor's listing row down as of `seq`. A replay changes nothing. */
async function tombstone(context: ObjectContext, removal: PendingRemoval): Promise<void> {
  const head = readHead(context.storage.sql);
  if (head === undefined) throw new Error("a removal on an artifact without a head");
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("the directory did not answer")), tombstoneTimeoutMs);
  });
  try {
    await Promise.race([
      context.directory.removeMembership(head.id, removal.actor, removal.seq, removal.since),
      timeout,
    ]);
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

/**
 * Step 3: the grant goes, with its fact in the same transaction, attributed to whoever reserved the
 * removal, and then the actor's open event streams.
 */
function endAccess(context: ObjectContext, removal: PendingRemoval): void {
  const { storage } = context;
  storage.transactionSync(() => {
    const deleted = deleteReservedGrant(storage.sql, removal.actor, removal.seq);
    if (deleted)
      recordFact(storage.sql, removal.by, {
        type: "grant.removed",
        refs: { target: removal.actor },
      });
  });
  endStreamsOf(context, removal.actor);
}

/**
 * Deny-first removal: reserve with a pending mark and a tombstone in the outbox, have the directory
 * apply the tombstone, then delete the grant. A failed or timed-out directory call cancels with a
 * restoring update; a crash between the steps leaves the mark, which the alarm completes.
 */
export async function removeGrant(
  context: ObjectContext,
  caller: ActorCaller,
  { target }: RemoveGrantInput,
): Promise<RemoveGrantResult> {
  const { storage } = context;
  const { sql } = storage;
  const reserved = storage.transactionSync((): Result<PendingRemoval, Denied | RemovalRefusal> => {
    const decision = decide(sql, caller);
    if (!decision.ok) return decision;
    const current = grantOf(sql, target);
    if (current === undefined) return { ok: false, error: { error: "no-grant" } };
    if (current.removalSeq !== undefined) return { ok: false, error: { error: "in-progress" } };
    if (current.role === "owner" && standingOwners(sql, target) === 0)
      return { ok: false, error: { error: "last-owner" } };
    const now = new Date().toISOString();
    const since = joinedAt(sql, target) ?? now;
    const seq = insertCatalogUpdate(sql, target, null, since, caller.actor, now);
    const by = attributionOf(caller);
    markRemoval(sql, target, seq, encodeAttribution(by));
    return { ok: true, value: { actor: target, seq, since, by } };
  });
  if (!reserved.ok) return reserved;
  const removal = reserved.value;
  const running = inFlight(context);
  running.add(removal.seq);
  try {
    // Arms the alarm, which keeps itself armed while this request carries the removal, so a crash
    // from here on is completed even if nobody calls the artifact again.
    await context.wake();
    try {
      await tombstone(context, removal);
    } catch (error) {
      console.error(`removing ${removal.actor} at ${removal.seq} failed; cancelling`, error);
      storage.transactionSync(() => {
        clearRemoval(sql, removal.actor, removal.seq);
        const role = grantOf(sql, removal.actor)?.role ?? null;
        const now = new Date().toISOString();
        insertCatalogUpdate(sql, removal.actor, role, removal.since, caller.actor, now);
      });
      await context.wake();
      return { ok: false, error: { error: "not-removed" } };
    }
    endAccess(context, removal);
    return { ok: true, value: undefined };
  } finally {
    running.delete(removal.seq);
  }
}

/**
 * Due work: completes each reserved removal no request is carrying, as after a crash between the
 * steps: the owner asked for it, and nobody is left to retry it. A failure throws, and the alarm
 * tries again.
 */
export const retryRemovals: DueWork = async (context) => {
  const running = inFlight(context);
  let carried = false;
  for (const removal of pendingRemovals(context.storage.sql)) {
    if (running.has(removal.seq)) {
      carried = true;
      continue;
    }
    running.add(removal.seq);
    try {
      await tombstone(context, removal);
      endAccess(context, removal);
    } finally {
      running.delete(removal.seq);
    }
  }
  return carried ? Date.now() + retryMs : undefined;
};
