import type { Applied, FileRef, PendingFile, RunOutcome, StoredReceipt } from "./contract";
import { refusal } from "./sql";

// The platform's migration runner, inside the facet that holds the app's database.
// Each file runs in one transaction with its ledger row and its receipt, under the rule that no
// file silently loses rows. Receipts live in the facet's ctx.storage.kv, which app code never
// receives and which SQL cannot reach, so app code can neither forge nor erase one.

/** The ledger beside the app's tables: for the app and for inspection. It decides nothing. */
export const ledgerTable = "__bricole_ledger";

const receiptKey = (position: number) => `bricole:receipt:${position}`;
const epochKey = (position: number) => `bricole:epoch:${position}`;

/** A name as SQL quotes it. */
export const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`;

/** The tables app code owns: everything but SQLite's own, Cloudflare's and the ledger. */
export function appTables(sql: SqlStorage): string[] {
  return sql
    .exec<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\' AND name <> ? ORDER BY name",
      ledgerTable,
    )
    .toArray()
    .map((row) => row.name);
}

function rowCounts(sql: SqlStorage): Map<string, number> {
  return new Map(
    appTables(sql).map((table) => [
      table,
      Number(sql.exec<{ n: number }>(`SELECT count(*) AS n FROM ${quoted(table)}`).one().n),
    ]),
  );
}

function ensureLedger(sql: SqlStorage): void {
  sql.exec(
    `CREATE TABLE IF NOT EXISTS ${ledgerTable} (position INTEGER PRIMARY KEY, name TEXT NOT NULL, digest TEXT NOT NULL, applied_at TEXT NOT NULL)`,
  );
}

/** The ledger in order, or [] before the runner has run. */
export function ledger(sql: SqlStorage): Applied[] {
  const exists = sql
    .exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", ledgerTable)
    .toArray();
  if (exists.length === 0) return [];
  return sql
    .exec<{ name: string; digest: string; applied_at: string }>(
      `SELECT name, digest, applied_at FROM ${ledgerTable} ORDER BY position`,
    )
    .toArray()
    .map((row) => ({ name: row.name, digest: row.digest, appliedAt: row.applied_at }));
}

/**
 * The fence at each position: an epoch, 0 until a null receipt answer moves it on. An apply carries
 * the epoch its supervisor read just before sending it, so one read before that answer, still
 * outstanding from a supervisor that restarted, can never commit there.
 */
export function epochs(storage: DurableObjectStorage, from: number, count: number): number[] {
  return Array.from(
    { length: count },
    (_, index) => storage.kv.get<number>(epochKey(from + index)) ?? 0,
  );
}

/** Why a file may not commit, the runner's rule in its words. */
class Refused extends Error {}

/** What stops a file before it runs: a receipt already at its position, or the fence. */
class Conflict extends Error {
  readonly found: FileRef | null;
  constructor(found: FileRef | null) {
    super("conflict");
    this.found = found;
  }
}

function applyOne(
  storage: DurableObjectStorage,
  position: number,
  attempt: string,
  epoch: number,
  file: PendingFile,
): Applied {
  const { sql, kv } = storage;
  return storage.transactionSync(() => {
    const existing = kv.get<StoredReceipt>(receiptKey(position));
    if (existing !== undefined)
      throw new Conflict({ name: existing.name, digest: existing.digest });
    // A null receipt answer since this apply read its epoch shut it out (receipt() below).
    if ((kv.get<number>(epochKey(position)) ?? 0) !== epoch) throw new Conflict(null);
    const refused = refusal(file.sql);
    if (refused !== undefined) throw new Refused(refused);

    ensureLedger(sql);
    const before = rowCounts(sql);
    sql.exec("PRAGMA defer_foreign_keys=ON");
    sql.exec(file.sql);
    // The ledger row is written before the checks, so a trigger or cascade it sets off is checked
    // with everything else this file did.
    const appliedAt = new Date().toISOString();
    sql.exec(
      `INSERT OR REPLACE INTO ${ledgerTable} (position, name, digest, applied_at) VALUES (?, ?, ?, ?)`,
      position,
      file.name,
      file.digest,
      appliedAt,
    );
    const broken = sql
      .exec<{ table: string; rowid: number | null; parent: string }>("PRAGMA foreign_key_check")
      .toArray()[0];
    if (broken !== undefined)
      throw new Refused(
        `After this file, a row of ${broken.table} (rowid ${String(broken.rowid)}) references a missing row of ${broken.parent}. Keep the rows it references, or remove the reference in the same file.`,
      );
    sql.exec("PRAGMA defer_foreign_keys=OFF");
    const after = rowCounts(sql);
    for (const [table, count] of before) {
      const now = after.get(table);
      if (now !== undefined && now < count)
        throw new Refused(
          `${table} had ${count} rows before this file and ${now} after. A migration carries schema, never data, so it may not remove rows from a table it keeps; an ON DELETE CASCADE child of a rebuilt table loses its rows this way.`,
        );
    }
    kv.put<StoredReceipt>(receiptKey(position), {
      name: file.name,
      digest: file.digest,
      attempt,
    });
    return { name: file.name, digest: file.digest, appliedAt };
  });
}

/**
 * Applies `pending` in order from position `from`, each file atomically with its ledger row and
 * receipt and only under the epoch its supervisor read for that position, stopping at the first
 * failure or conflict. What committed before stays committed.
 */
export function run(
  storage: DurableObjectStorage,
  from: number,
  attempt: string,
  read: readonly number[],
  pending: readonly PendingFile[],
): RunOutcome {
  const applied: Applied[] = [];
  for (const [index, file] of pending.entries()) {
    const position = from + index;
    try {
      applied.push(applyOne(storage, position, attempt, read[index] ?? -1, file));
    } catch (error) {
      if (error instanceof Conflict)
        return {
          ok: false,
          applied,
          conflict: {
            position,
            expected: { name: file.name, digest: file.digest },
            found: error.found,
          },
        };
      const message = error instanceof Error ? error.message : String(error);
      return { ok: false, applied, failed: { name: file.name, message } };
    }
  }
  return { ok: true, applied };
}

/**
 * The receipt at `position`, or null. A null answer is final: in the same transaction it moves the
 * position's epoch on, so no apply that read the epoch before this answer can commit there.
 */
export function receipt(storage: DurableObjectStorage, position: number): StoredReceipt | null {
  return storage.transactionSync(() => {
    const found = storage.kv.get<StoredReceipt>(receiptKey(position));
    if (found !== undefined) return found;
    storage.kv.put(epochKey(position), (storage.kv.get<number>(epochKey(position)) ?? 0) + 1);
    return null;
  });
}
