import type { ActorId, ArtifactId, Result } from "@bricole/protocol";
import { actingAs } from "./acting";
import { toListedArtifact } from "./decode";
import { selectListing, selectMembership, type PageListing } from "./listing-read";
import { putArtifact, putMembership, putProperties } from "./listing-write";
import type {
  Acting,
  CredentialEnded,
  ListedDisplay,
  ListingRead,
  ListingRows,
  MembershipUpdate,
  NotPermitted,
} from "./rpc";

// The listing index: each actor's memberships, owners among them, and one
// display row per artifact, which the artifacts deliver from their outboxes, so a listing is one
// call here.

/**
 * Applies one delivery from an artifact's outbox in one transaction: its display row and any
 * memberships, so a membership is never listed without its title. Each carries its own ordering
 * (the head revision, the update's sequence number), so a replayed or delayed delivery changes
 * nothing a newer one wrote.
 */
export function applyListing(
  storage: DurableObjectStorage,
  display: ListedDisplay,
  memberships: readonly MembershipUpdate[],
): void {
  storage.transactionSync(() => putListing(storage.sql, display, memberships));
}

function putListing(
  sql: SqlStorage,
  display: ListedDisplay,
  memberships: readonly MembershipUpdate[],
): void {
  if (!sql.exec("SELECT 1 FROM deleted_artifacts WHERE id = ?", display.id).next().done) return;
  // Memberships first: a new row without a publish time starts at its owners' `since`.
  for (const { actor, role, since, seq } of memberships)
    putMembership(sql, display.id, actor, role, since, seq);
  putArtifact(
    sql,
    display.id,
    display.title,
    display.revision,
    display.preview ?? null,
    display.listing ?? null,
    display.updated ?? null,
    display.base ?? null,
    display.served ?? 0,
  );
  putProperties(sql, display);
}

/**
 * Applies an artifact's whole listing state as `applyListing` does, for a backfill an admin asked
 * for: refused, writing nothing, unless `by` still holds host.maintain with a live credential.
 */
export function applyResend(
  storage: DurableObjectStorage,
  display: ListedDisplay,
  memberships: readonly MembershipUpdate[],
  by: Acting,
): Result<void, CredentialEnded | NotPermitted> {
  const { sql } = storage;
  return storage.transactionSync((): Result<void, CredentialEnded | NotPermitted> => {
    const acting = actingAs(sql, by, "host.maintain", new Date().toISOString());
    if (!acting.ok) return acting;
    putListing(sql, display, memberships);
    return { ok: true, value: undefined };
  });
}

/**
 * Takes `actor`'s row on `artifact` out of every listing, as of the artifact's update `seq`, and
 * keeps it as a tombstone so a delayed older addition cannot bring it back. Deny-first: a
 * removal calls this, and must succeed, before its grant ends. `at` stands in for
 * `since` if the row never arrived. Throws, writing nothing, unless the row is hidden afterwards.
 */
export function removeMembership(
  storage: DurableObjectStorage,
  artifact: ArtifactId,
  actor: ActorId,
  seq: number,
  at: string,
): void {
  const { sql } = storage;
  storage.transactionSync(() => {
    putMembership(sql, artifact, actor, null, at, seq);
    const row = selectMembership(sql, actor, artifact);
    if (row === undefined || row["role"] !== null)
      throw new Error(`removing ${actor} from ${artifact} at ${seq} left the row listed`);
  });
}

/**
 * Pages of `actor`'s listing, one per read, each in one query: rows in the read's sort order,
 * already titled and with their owners named. Only what the artifacts delivered is here, so a new share
 * may take a moment to appear.
 */
export function listArtifacts(
  storage: DurableObjectStorage,
  actor: ActorId,
  reads: readonly ListingRead[],
  page?: PageListing,
): ListingRows[] {
  const { sql } = storage;
  return reads.map(({ relation, sort = "updated", after, count, property, base }): ListingRows => {
    const filter = { property, base };
    const rows = selectListing(sql, actor, relation, sort, after, count, filter, page).map(
      toListedArtifact,
    );
    const holdsAny =
      rows.length > 0 ||
      (after !== undefined &&
        selectListing(sql, actor, relation, sort, undefined, 1, filter, page).length > 0);
    return { rows, holdsAny };
  });
}

/**
 * Search uses the same membership projection as the library, filtering before its page limit, and
 * lists newest `since` first: a cursor of another sort starts from the newest row.
 */
export function searchArtifacts(
  storage: DurableObjectStorage,
  actor: ActorId,
  title: string,
  after: ListingRead["after"],
  count: number,
) {
  const from = after?.sort === "created" ? after : undefined;
  return selectListing(storage.sql, actor, { title }, "created", from, count).map(toListedArtifact);
}
