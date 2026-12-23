import { z } from "zod";
import { hostId } from "./company";
import { pageLimit, toPage } from "./page";
import { originalId } from "./promotion";
import { findHost, hostSummary, type HostSummary, type Original } from "./registry-store";

export const inventoryQuery = z.strictObject({ cursor: hostId.optional(), limit: pageLimit });
export type InventoryQuery = z.infer<typeof inventoryQuery>;

export type Inventory = { hosts: (HostSummary | Original)[]; nextCursor: string | null };

/**
 * Every reservation in host ID order, whatever its status or current routing. IDs never change and
 * rows are never deleted, so a traversal returns each host that existed when it began exactly once.
 * The promoted original has no row; its all-zero ID sorts before every other. Each page reads at
 * most limit + 1 rows through the primary key.
 */
export function listHosts(
  storage: DurableObjectStorage,
  { cursor, limit }: InventoryQuery,
  env: Env,
): Inventory {
  const original = cursor === undefined ? findHost(storage, { id: originalId }, env) : undefined;
  const first: Original[] =
    original && !("slug" in original) ? [{ id: original.id, status: original.status }] : [];
  const rows = storage.sql
    .exec(
      "SELECT id, slug, external_id AS externalId, status FROM hosts WHERE id > ? ORDER BY id LIMIT ?",
      cursor ?? "",
      limit + 1 - first.length,
    )
    .toArray();
  const { items, nextCursor } = toPage(
    [...first, ...rows.map((row) => hostSummary.parse(row))],
    limit,
    (host) => host.id,
  );
  return { hosts: items, nextCursor };
}
