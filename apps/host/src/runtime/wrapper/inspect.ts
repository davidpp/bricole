import type { Json, Rows, Table } from "./contract";
import { appTables, ledgerTable, quoted } from "./runner";

// Read-only views of the app's database for whoever may publish it. The platform
// composes every query here: no caller SQL, no write. The ledger is listed beside the app's tables,
// so inspection shows it as the app's code left it.

function tableNames(sql: SqlStorage): string[] {
  const hasLedger =
    sql.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", ledgerTable).toArray()
      .length > 0;
  return hasLedger ? [...appTables(sql), ledgerTable].toSorted() : appTables(sql);
}

export function tables(sql: SqlStorage): Table[] {
  return tableNames(sql).map((name) => ({
    name,
    columns: sql
      .exec<{ name: string; type: string; notnull: number; pk: number }>(
        // table_xinfo lists generated columns too; hidden = 1 marks a virtual table's own.
        'SELECT name, type, "notnull", pk FROM pragma_table_xinfo(?) WHERE hidden <> 1 ORDER BY cid',
        name,
      )
      .toArray()
      .map((column) => ({
        name: column.name,
        type: column.type,
        notNull: column.notnull === 1,
        primaryKey: column.pk > 0,
      })),
  }));
}

/**
 * What a table's stable order follows. A rowid table pages by its rowid, under whichever of
 * SQLite's three names for it no declared column shadows, read under an alias no column has; a
 * WITHOUT ROWID table, or one whose every rowid name is a column, by its primary key, read from
 * the row itself. A table with neither pages by position over all its columns, since its rows
 * may repeat exactly and a key past the last one shown would skip a repeat.
 */
type Order =
  | { readonly kind: "rowid"; readonly name: string; readonly alias: string }
  | { readonly kind: "columns"; readonly columns: readonly string[] }
  | { readonly kind: "offset"; readonly columns: readonly string[] };

function orderOf(sql: SqlStorage, table: string): Order {
  const columns = sql
    .exec<{ name: string; pk: number }>(
      "SELECT name, pk FROM pragma_table_xinfo(?) WHERE hidden <> 1",
      table,
    )
    .toArray();
  const declared = new Set(columns.map((column) => column.name.toLowerCase()));
  const withoutRowid =
    sql.exec<{ wr: number }>("SELECT wr FROM pragma_table_list(?)", table).toArray()[0]?.wr === 1;
  const name = ["rowid", "_rowid_", "oid"].find((candidate) => !declared.has(candidate));
  if (!withoutRowid && name !== undefined) {
    let alias = "__bricole_rowid";
    while (declared.has(alias.toLowerCase())) alias += "_";
    return { kind: "rowid", name, alias };
  }
  const key = columns
    .filter((column) => column.pk > 0)
    .toSorted((a, b) => a.pk - b.pk)
    .map((column) => column.name);
  return key.length > 0
    ? { kind: "columns", columns: key }
    : { kind: "offset", columns: columns.map((column) => column.name) };
}

const base64 = (bytes: Uint8Array) => {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
};
const unbase64 = (text: string) => Uint8Array.from(atob(text), (char) => char.charCodeAt(0));

/** A key value as the cursor carries it: a BLOB as `{b: base64}`, so it binds back as bytes. */
type CursorValue = null | number | string | { readonly b: string };

function encodeCursor(values: readonly SqlStorageValue[]): string {
  const carried: CursorValue[] = values.map((value) =>
    value instanceof ArrayBuffer ? { b: base64(new Uint8Array(value)) } : value,
  );
  return base64(new TextEncoder().encode(JSON.stringify(carried)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

function decodeCursor(cursor: string, length: number): SqlStorageValue[] | undefined {
  try {
    const values: unknown = JSON.parse(
      new TextDecoder().decode(unbase64(cursor.replaceAll("-", "+").replaceAll("_", "/"))),
    );
    if (!Array.isArray(values) || values.length !== length) return undefined;
    const bound: SqlStorageValue[] = [];
    for (const value of values) {
      if (value === null || typeof value === "string" || typeof value === "number")
        bound.push(value);
      else if (typeof value === "object" && typeof value.b === "string")
        bound.push(unbase64(value.b).buffer as ArrayBuffer);
      else return undefined;
    }
    return bound;
  } catch {
    // Not a cursor this runtime gave out.
    return undefined;
  }
}

function toJson(value: SqlStorageValue): Json {
  return value instanceof ArrayBuffer ? { base64: base64(new Uint8Array(value)) } : value;
}

/** One page of `table` in its stable order, after `cursor`, which is opaque to the caller. */
export function rows(
  sql: SqlStorage,
  table: string,
  page: { readonly cursor?: string | undefined; readonly limit: number },
): Rows {
  if (!tableNames(sql).includes(table)) return { ok: false, error: "no-such-table" };
  const order = orderOf(sql, table);
  if (order.kind === "offset") return byPosition(sql, table, order.columns, page);
  const keys = order.kind === "rowid" ? [order.name] : order.columns;
  const after = page.cursor === undefined ? undefined : decodeCursor(page.cursor, keys.length);
  if (page.cursor !== undefined && after === undefined) return { ok: false, error: "bad-cursor" };
  const tuple = `(${keys.map(quoted).join(", ")})`;
  const where = after === undefined ? "" : `WHERE ${tuple} > (${keys.map(() => "?").join(", ")})`;
  const select = order.kind === "rowid" ? `${order.name} AS ${quoted(order.alias)}, *` : "*";
  const found = sql
    .exec(
      `SELECT ${select} FROM ${quoted(table)} ${where} ORDER BY ${keys.map(quoted).join(", ")} LIMIT ?`,
      ...(after ?? []),
      page.limit + 1,
    )
    .toArray();
  const shown = found.slice(0, page.limit);
  const last = shown.at(-1);
  const keyOf = (row: Record<string, SqlStorageValue>) =>
    order.kind === "rowid"
      ? [row[order.alias] ?? null]
      : order.columns.map((column) => row[column] ?? null);
  return {
    ok: true,
    rows: shown.map((row) =>
      Object.fromEntries(
        Object.entries(row)
          .filter(([name]) => order.kind !== "rowid" || name !== order.alias)
          .map(([name, value]) => [name, toJson(value)]),
      ),
    ),
    nextCursor: found.length > page.limit && last !== undefined ? encodeCursor(keyOf(last)) : null,
  };
}

/** A page by position, for a table with no rowid name free and no primary key. */
function byPosition(
  sql: SqlStorage,
  table: string,
  columns: readonly string[],
  page: { readonly cursor?: string | undefined; readonly limit: number },
): Rows {
  const [offset] = page.cursor === undefined ? [0] : (decodeCursor(page.cursor, 1) ?? []);
  if (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0)
    return { ok: false, error: "bad-cursor" };
  const found = sql
    .exec(
      `SELECT * FROM ${quoted(table)} ORDER BY ${columns.map(quoted).join(", ")} LIMIT ? OFFSET ?`,
      page.limit + 1,
      offset,
    )
    .toArray();
  return {
    ok: true,
    rows: found
      .slice(0, page.limit)
      .map((row) =>
        Object.fromEntries(Object.entries(row).map(([name, value]) => [name, toJson(value)])),
      ),
    nextCursor: found.length > page.limit ? encodeCursor([offset + page.limit]) : null,
  };
}
