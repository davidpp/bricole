import type { DirectoryObject } from "./directory/directory-object";
import type { Acting, CredentialEnded, ListedDisplay, NotPermitted } from "./directory/rpc";
import {
  lastSeq,
  latestUpdates,
  listingDelivery,
  readHead,
  updatesAfter,
  type MembershipUpdate,
} from "./operations/stored";
import { readProperties, propertiesVersion } from "./operations/stored-properties";
import { readHeadManifest, readHeadPreview } from "./operations/stored-bundles";
import { pendingRemovals } from "./operations/stored-grants";
import { lastBaseMove, readRecordedBase } from "./operations/stored-base";
import type { Manifest, Result } from "@bricole/protocol";
import type { Denied } from "./rpc";
import { recordListingDelivery } from "./storage/catalog-update-write";

/** A backfill: how many memberships the artifact sent the directory's listing index. */
export type ResendResult = Result<
  { readonly memberships: number },
  Denied | CredentialEnded | NotPermitted
>;

// Updates one delivery reads and sends, so a long outbox, such as the whole history an artifact
// sends the directory on its first start with the listing index, goes over several alarms instead of in one
// call that every retry repeats. Kept from the D1 catalog's bound, not measured.
const deliveryChunk = 100;

type Directory = DurableObjectStub<DirectoryObject>;

/** The listing scope a head asks for: its filters, [] for everything, or null when it asks none. */
function listingOf(manifest: Pick<Manifest, "listing"> | undefined): string[] | null {
  const asked = manifest?.listing;
  return asked === undefined ? null : (asked.property ?? []);
}

/**
 * The display row the directory should hold, or undefined for an object that was never created. A
 * based head's preview and listing request are the ones its served base revision gives it, so the
 * row carries the base move it reflects.
 */
function display(sql: SqlStorage): ListedDisplay | undefined {
  const head = readHead(sql);
  return (
    head && {
      id: head.id,
      title: head.title,
      revision: head.revision,
      updated: head.published,
      preview: readHeadPreview(sql)?.digest ?? null,
      listing: listingOf(readHeadManifest(sql)),
      base: readRecordedBase(sql, head.revision)?.artifact ?? null,
      properties: readProperties(sql),
      propertiesVersion: propertiesVersion(sql),
      served: lastBaseMove(sql),
    }
  );
}

/**
 * Whether the directory lacks an update, the current head or what it serves since its last base
 * move, or a grant removal waits on its tombstone: the object's start sets the alarm for either, so a removal interrupted by a crash is
 * completed.
 */
export function hasPendingDelivery(storage: DurableObjectStorage): boolean {
  const { sql } = storage;
  const head = readHead(sql);
  const delivered = listingDelivery(sql);
  return (
    head !== undefined &&
    (lastSeq(sql) > delivered.seq ||
      head.revision > delivered.revision ||
      propertiesVersion(sql) > delivered.propertiesVersion ||
      lastBaseMove(sql) > delivered.served ||
      pendingRemovals(sql).length > 0)
  );
}

/**
 * Sends the directory's listing index the artifact's current display row and its oldest
 * unacknowledged membership updates, at most `deliveryChunk` of them, in one call it applies in one
 * transaction, then records exactly those as delivered. Returns whether more remain. A failure
 * throws and leaves them pending for the next attempt. Each update carries its full state and
 * sequence number, and the display row its revision and base move, so applying one twice or out of
 * order changes nothing.
 */
export async function deliverListing(
  storage: DurableObjectStorage,
  directory: Directory,
): Promise<boolean> {
  const { sql } = storage;
  const current = display(sql);
  if (current === undefined) return false;
  const delivered = listingDelivery(sql);
  const pending = updatesAfter(sql, delivered.seq, deliveryChunk);
  if (
    pending.length === 0 &&
    current.revision <= delivered.revision &&
    (current.propertiesVersion ?? 0) <= delivered.propertiesVersion &&
    (current.served ?? 0) <= delivered.served
  )
    return false;
  await directory.applyListing(current, pending.map(membership));
  // Updates a create or grant recorded during the call are newer than the chunk and stay pending,
  // and so does a head a publish moved meanwhile.
  recordListingDelivery(
    sql,
    pending.at(-1)?.seq ?? delivered.seq,
    current.revision,
    current.propertiesVersion ?? 0,
    current.served ?? 0,
  );
  return hasPendingDelivery(storage);
}

/**
 * Sends the directory every membership as it stands now, with the display row, whatever was
 * delivered before, and returns how many memberships it sent: the backfill `by` asked for, for an
 * artifact the directory may never have heard from. The directory checks `by` in the write's own
 * transaction. Safe to repeat. Undefined for an object that was never created.
 */
export async function resendListing(
  storage: DurableObjectStorage,
  directory: Directory,
  by: Acting,
): Promise<Result<number, CredentialEnded | NotPermitted> | undefined> {
  const { sql } = storage;
  const current = display(sql);
  if (current === undefined) return undefined;
  const memberships = latestUpdates(sql);
  const applied = await directory.applyResend(current, memberships.map(membership), by);
  if (!applied.ok) return applied;
  // Each actor's latest update includes the newest of all, so everything up to it is delivered.
  recordListingDelivery(
    sql,
    memberships.at(-1)?.seq ?? 0,
    current.revision,
    current.propertiesVersion ?? 0,
    current.served ?? 0,
  );
  return { ok: true, value: memberships.length };
}

// Copied, so only the fields the directory takes cross the call.
const membership = ({ actor, role, since, seq }: MembershipUpdate) => ({ actor, role, since, seq });
