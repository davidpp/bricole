import {
  Admission,
  AdmissionMode,
  type ActorId,
  type AdmissionEntry,
  type HostAdmission,
  type Result,
} from "@bricole/protocol";
import { actingAs } from "./acting";
import { setupClosed } from "./actors";
import type { Acting, CredentialEnded, NotPermitted } from "./rpc";

// Who may ask for an email sign-in code: the host's mode and its admitted entries, changed by
// admins at runtime. The edge asks `admitsEmail` before it asks the identity Worker for a code, so
// a refused address is never mailed.

/** The entry is not admitted: nothing was removed. */
export type NoSuchAdmission = { readonly error: "not-found" };

const admittedColumns = "SELECT entry, added_by, added_at FROM admitted";

const toAdmission = (row: Record<string, SqlStorageValue>): Admission =>
  Admission.parse({ entry: row["entry"], addedBy: row["added_by"], addedAt: row["added_at"] });

function selectAdmitted(sql: SqlStorage, entry: string): Admission | undefined {
  const row = sql.exec(`${admittedColumns} WHERE entry = ?`, entry).next();
  return row.done ? undefined : toAdmission(row.value);
}

function selectMode(sql: SqlStorage): AdmissionMode {
  return AdmissionMode.parse(sql.exec("SELECT mode FROM admission").toArray()[0]?.["mode"]);
}

/** Adds `entry` unless it is there, and answers it as stored, with whether this call added it. */
function admit(
  sql: SqlStorage,
  entry: AdmissionEntry,
  by: ActorId | null,
  now: string,
): { readonly entry: Admission; readonly added: boolean } {
  const stored = selectAdmitted(sql, entry);
  if (stored !== undefined) return { entry: stored, added: false };
  sql.exec("INSERT INTO admitted (entry, added_by, added_at) VALUES (?, ?, ?)", entry, by, now);
  return { entry: Admission.parse({ entry, addedBy: by, addedAt: now }), added: true };
}

/** The mode and every entry, oldest first, as `by` acting with actors.manage. */
export function readAdmission(
  storage: DurableObjectStorage,
  by: Acting,
): Result<HostAdmission, CredentialEnded | NotPermitted> {
  const { sql } = storage;
  return storage.transactionSync((): Result<HostAdmission, CredentialEnded | NotPermitted> => {
    const acting = actingAs(sql, by, "actors.manage", new Date().toISOString());
    if (!acting.ok) return acting;
    const entries = sql.exec(`${admittedColumns} ORDER BY added_at, entry`).toArray();
    return { ok: true, value: { mode: selectMode(sql), entries: entries.map(toAdmission) } };
  });
}

/** Replaces the host's mode, as `by` acting with actors.manage. */
export function setAdmissionMode(
  storage: DurableObjectStorage,
  mode: AdmissionMode,
  by: Acting,
): Result<AdmissionMode, CredentialEnded | NotPermitted> {
  const { sql } = storage;
  return storage.transactionSync((): Result<AdmissionMode, CredentialEnded | NotPermitted> => {
    const acting = actingAs(sql, by, "actors.manage", new Date().toISOString());
    if (!acting.ok) return acting;
    sql.exec("UPDATE admission SET mode = ?", mode);
    return { ok: true, value: mode };
  });
}

/** Admits `entry`, as `by` acting with actors.manage; one already admitted is kept as it was. */
export function admitEntry(
  storage: DurableObjectStorage,
  entry: AdmissionEntry,
  by: Acting,
): Result<{ readonly entry: Admission; readonly added: boolean }, CredentialEnded | NotPermitted> {
  const { sql } = storage;
  return storage.transactionSync(() => {
    const now = new Date().toISOString();
    const acting = actingAs(sql, by, "actors.manage", now);
    if (!acting.ok) return acting;
    return { ok: true, value: admit(sql, entry, acting.value, now) };
  });
}

/** Removes `entry`, as `by` acting with actors.manage. Nobody it admitted is disabled. */
export function removeAdmission(
  storage: DurableObjectStorage,
  entry: AdmissionEntry,
  by: Acting,
): Result<Admission, NoSuchAdmission | CredentialEnded | NotPermitted> {
  const { sql } = storage;
  return storage.transactionSync(
    (): Result<Admission, NoSuchAdmission | CredentialEnded | NotPermitted> => {
      const acting = actingAs(sql, by, "actors.manage", new Date().toISOString());
      if (!acting.ok) return acting;
      const stored = selectAdmitted(sql, entry);
      if (stored === undefined) return { ok: false, error: { error: "not-found" } };
      sql.exec("DELETE FROM admitted WHERE entry = ?", entry);
      return { ok: true, value: stored };
    },
  );
}

/**
 * Admits the address an owner just invited to an artifact, so its recipient can sign in to accept.
 * The artifact object has checked the owner; an address already admitted is kept as it was.
 */
export function admitInvited(storage: DurableObjectStorage, email: string, owner: ActorId): void {
  storage.transactionSync(() => admit(storage.sql, email, owner, new Date().toISOString()));
}

/**
 * Whether `email`, already lowercased, may ask for a code: the host is open, the address or its
 * @domain is admitted, a link of `issuer` last proved this address, or the host has never had an
 * admin, so its first admin must be able to sign in to claim it. CREATORS is the edge's to check.
 */
export function admitsEmail(storage: DurableObjectStorage, issuer: string, email: string): boolean {
  const { sql } = storage;
  if (selectMode(sql) === "open" || !setupClosed(storage)) return true;
  const domain = email.slice(email.lastIndexOf("@"));
  return !sql
    .exec(
      `SELECT 1 FROM admitted WHERE entry IN (?, ?)
       UNION ALL SELECT 1 FROM access_links WHERE issuer = ? AND email = ?
       LIMIT 1`,
      email,
      domain,
      issuer,
      email,
    )
    .next().done;
}
