import type { Result } from "@bricole/protocol";
import { z } from "zod";
import { applyMigrations } from "../object/sqlite-migrations";

const migrations = [
  `CREATE TABLE hosts (
    id TEXT NOT NULL PRIMARY KEY,
    slug TEXT NOT NULL UNIQUE,
    external_id TEXT NOT NULL UNIQUE,
    owner_issuer TEXT NOT NULL,
    owner_subject TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('active', 'suspended'))
  )`,
];

export function migrateRegistry(storage: DurableObjectStorage): void {
  applyMigrations(storage, migrations, "host registry");
}

// Both keys must round-trip through SQLite exactly. Never trim or case-fold an Access subject.
const key = z
  .string()
  .refine((value) => value.trim().length > 0 && value.isWellFormed() && !value.includes("\0"));
export const hostSlug = z
  .string()
  .regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/)
  .refine((s) => s !== "control");
export const provisionInput = z.strictObject({
  externalId: key,
  slug: hostSlug,
  ownerSubject: key,
});
const host = provisionInput.extend({
  ownerIssuer: key,
  id: z.string().regex(/^[0-9a-f]{24}$/),
  status: z.enum(["active", "suspended"]),
});

const optionalHost = host.optional();

export type Host = z.infer<typeof host>;
export type HostKey = { slug: string } | { id: string };
export type Provision = Result<{ host: Host; created: boolean }, "invalid-request" | "conflict">;

const columns =
  "id, slug, external_id AS externalId, owner_issuer AS ownerIssuer, owner_subject AS ownerSubject, status";

export function findHost(sql: SqlStorage, where: HostKey): Host | undefined {
  const row =
    "slug" in where
      ? sql.exec(`SELECT ${columns} FROM hosts WHERE slug = ?`, where.slug)
      : sql.exec(`SELECT ${columns} FROM hosts WHERE id = ?`, where.id);
  return optionalHost.parse(row.toArray()[0]);
}

export function provisionHost(
  storage: DurableObjectStorage,
  input: unknown,
  ownerIssuer: string,
): Provision {
  const parsed = provisionInput.safeParse(input);
  if (!parsed.success || !key.safeParse(ownerIssuer).success)
    return { ok: false, error: "invalid-request" };
  const { externalId, slug, ownerSubject } = parsed.data;
  const { sql } = storage;
  return storage.transactionSync((): Provision => {
    // Both reservations are permanent. Even a retry after suspension only reads the original row.
    const row = sql
      .exec(`SELECT ${columns} FROM hosts WHERE external_id = ? OR slug = ?`, externalId, slug)
      .toArray()[0];
    if (row !== undefined) {
      const existing = host.parse(row);
      if (
        existing.externalId !== externalId ||
        existing.slug !== slug ||
        existing.ownerIssuer !== ownerIssuer ||
        existing.ownerSubject !== ownerSubject
      )
        return { ok: false, error: "conflict" };
      return { ok: true, value: { host: existing, created: false } };
    }

    const id = Array.from(crypto.getRandomValues(new Uint8Array(12)), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
    sql.exec(
      "INSERT INTO hosts (id, slug, external_id, owner_issuer, owner_subject, status) VALUES (?, ?, ?, ?, ?, 'active')",
      id,
      slug,
      externalId,
      ownerIssuer,
      ownerSubject,
    );
    return {
      ok: true,
      value: {
        host: { id, slug, externalId, ownerIssuer, ownerSubject, status: "active" },
        created: true,
      },
    };
  });
}

export function setHostStatus(
  sql: SqlStorage,
  id: string,
  status: Host["status"],
): Host | undefined {
  const updated = sql.exec(
    `UPDATE hosts SET status = ? WHERE id = ? RETURNING ${columns}`,
    status,
    id,
  );
  return optionalHost.parse(updated.toArray()[0]);
}
