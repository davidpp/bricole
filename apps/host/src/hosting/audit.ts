import { z } from "zod";
import { hostId } from "./company";
import { pageLimit, toPage } from "./page";

/** The newest entries kept. Each new entry removes whatever falls out of this window. */
export const maxAuditEntries = 10_000;

const role = z.enum(["operator", "provisioner"]);
const action = z.enum([
  "host.provision",
  "host.suspend",
  "host.resume",
  "host.default-role",
  "quota.replace",
  "quota.reset",
  "domain.challenge",
  "domain.verify",
  "invitation.add",
  "invitation.remove",
]);
const result = z.enum(["succeeded", "refused", "failed"]);

// These strict shapes are all an entry can hold. Slugs, external IDs, addresses, domains, quota
// values and request details have no field, so a caller cannot store one by mistake.
const auditIntent = z.strictObject({ role, action, host: hostId.optional() });
const auditOutcome = z.strictObject({ result, host: hostId.optional() });
export type AuditIntent = z.infer<typeof auditIntent>;
export type AuditOutcome = z.infer<typeof auditOutcome>;

export const auditQuery = z.strictObject({
  cursor: z
    .string()
    .regex(/^[1-9][0-9]{0,14}$/)
    .optional(),
  limit: pageLimit,
});
export type AuditQuery = z.infer<typeof auditQuery>;

const time = z
  .number()
  .int()
  .transform((ms) => new Date(ms).toISOString());
const storedEntry = z.strictObject({
  id: z.number().int().positive(),
  role,
  action,
  host: hostId.nullable(),
  // An entry without an outcome is still running, or its Worker stopped before saving one.
  result: result.nullable().transform((value) => value ?? ("pending" as const)),
  startedAt: time,
  finishedAt: time.nullable(),
});
export type AuditEntry = z.infer<typeof storedEntry>;
export type AuditPage = { entries: AuditEntry[]; nextCursor: string | null };

/** Server time only. Pruning is a key range below the new entry, never a scan. */
export function beginAudit(storage: DurableObjectStorage, input: AuditIntent): number {
  const intent = auditIntent.parse(input);
  const { sql } = storage;
  return storage.transactionSync(() => {
    const row = sql
      .exec(
        "INSERT INTO audit(started_at, role, action, host_id) VALUES (?, ?, ?, ?) RETURNING seq",
        Date.now(),
        intent.role,
        intent.action,
        intent.host ?? null,
      )
      .one();
    const seq = z.number().int().positive().parse(row["seq"]);
    sql.exec("DELETE FROM audit WHERE seq <= ?", seq - maxAuditEntries);
    return seq;
  });
}

/** The first outcome stands. An entry already out of the retained window is left alone. */
export function finishAudit(
  storage: DurableObjectStorage,
  entry: number,
  input: AuditOutcome,
): void {
  const outcome = auditOutcome.parse(input);
  storage.sql.exec(
    "UPDATE audit SET finished_at = ?, result = ?, host_id = coalesce(host_id, ?) WHERE seq = ? AND result IS NULL",
    Date.now(),
    outcome.result,
    outcome.host ?? null,
    z.number().int().positive().parse(entry),
  );
}

/** Newest first. Entries added during a traversal come before its first page, never inside it. */
export function readAudit(storage: DurableObjectStorage, { cursor, limit }: AuditQuery): AuditPage {
  const rows = storage.sql
    .exec(
      "SELECT seq AS id, role, action, host_id AS host, result, started_at AS startedAt, finished_at AS finishedAt FROM audit WHERE seq < ? ORDER BY seq DESC LIMIT ?",
      cursor === undefined ? Number.MAX_SAFE_INTEGER : Number(cursor),
      limit + 1,
    )
    .toArray();
  const { items, nextCursor } = toPage(
    rows.map((row) => storedEntry.parse(row)),
    limit,
    (entry) => String(entry.id),
  );
  return { entries: items, nextCursor };
}
