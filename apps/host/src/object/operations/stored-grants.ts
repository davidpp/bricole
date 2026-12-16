import { insertCatalogUpdate } from "../storage/catalog-update-write";
import { putGrant } from "../storage/grant-write";
import { joinedAt } from "./stored";
import { ActorId, ListedArtifact, Role } from "@bricole/protocol";
import { selectGrant, selectPendingRemovals, selectStandingOwners } from "../storage/grant-read";
import { decodeAttribution, recordFact, type Attribution } from "./stored-events";

// Grants as the grant operations read them, parsed before they are trusted, as in
// every stored-<area>.ts. A row that fails to parse is corrupt storage, so it throws.

/** One actor's grant, and the tombstone's sequence number while its removal is in progress. */
export type StoredGrant = { readonly role: Role; readonly removalSeq: number | undefined };

function toSeq(value: SqlStorageValue | undefined): number {
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 1) return value;
  throw new Error(`removal sequence ${String(value)} is not an integer from 1`);
}

export function grantOf(sql: SqlStorage, actor: ActorId): StoredGrant | undefined {
  const row = selectGrant(sql, actor);
  if (row === undefined) return undefined;
  const seq = row["removal_seq"];
  return { role: Role.parse(row["role"]), removalSeq: seq === null ? undefined : toSeq(seq) };
}

/** A reserved removal: whose, its tombstone's sequence number, and the since it carries. */
export type PendingRemoval = {
  readonly actor: ActorId;
  readonly seq: number;
  readonly since: string;
  /**
   * Who reserved it, for the fact its completion records. A reservation from before the event log
   * names its actor by the tombstone and its credential as unknown.
   */
  readonly by: Attribution;
};

export function pendingRemovals(sql: SqlStorage): PendingRemoval[] {
  return selectPendingRemovals(sql).map((row) => ({
    actor: ActorId.parse(row["actor"]),
    seq: toSeq(row["removal_seq"]),
    since: ListedArtifact.shape.since.parse(row["since"]),
    by:
      row["removal_by"] === null
        ? { actor: ActorId.parse(row["changed_by"]), credential: { kind: "unknown" } }
        : decodeAttribution(String(row["removal_by"])),
  }));
}

/** How many owners other than `except` would remain, with removals in progress counted as done. */
export function standingOwners(sql: SqlStorage, except: ActorId): number {
  const owners = selectStandingOwners(sql, except)["owners"];
  if (typeof owners !== "number") throw new Error("the owner count is not a number");
  return owners;
}

/** Persist the authorized grant, its listing update and its audit fact in the same transaction. */
export function writeGrantedRole(
  sql: SqlStorage,
  by: Attribution,
  target: ActorId,
  role: Role,
): void {
  const now = new Date().toISOString();
  putGrant(sql, { actor: target, role }, by.actor, now);
  insertCatalogUpdate(sql, target, role, joinedAt(sql, target) ?? now, by.actor, now);
  recordFact(sql, by, { type: "grant.set", refs: { target, role } });
}
