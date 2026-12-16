import { RowPage, type Page, type Result, type TableList } from "@bricole/protocol";
import { decideArtifact } from "../../domain/gate";
import type { ObjectContext } from "../context";
import type { ActorCaller, Denied } from "../rpc";
import { roleOf } from "./stored";
import { readHeadCode, type HeadCode } from "./stored-runtime";
import { encode, type Wire } from "./stored-wire";

// Read-only views of the artifact's own database, for whoever may publish it. The
// runtime composes every query inside the facet; there is no caller SQL and no write.

/** A caller's mistake in a read: a table the database lacks, or a cursor the runtime never gave. */
export type Unreadable = {
  readonly error: "invalid-request";
  readonly path: "table" | "cursor";
  readonly message: string;
};

function gate(context: ObjectContext, caller: ActorCaller): Result<HeadCode | undefined, Denied> {
  const { sql } = context.storage;
  const head = readHeadCode(sql);
  const decision = decideArtifact(
    "artifact.publish",
    roleOf(sql, caller),
    caller.credential,
    head?.bindings ?? [],
  );
  return decision.ok ? { ok: true, value: head } : decision;
}

const holdsDatabase = (head: HeadCode | undefined) => head?.bindings.includes("database") === true;

export type InspectStorageInput = Record<string, never>;
export type InspectStorageResult = Result<TableList, Denied>;

/** The tables of the artifact's own database; none when its head declares no database. */
export async function inspectStorage(
  context: ObjectContext,
  caller: ActorCaller,
  _input: InspectStorageInput,
): Promise<InspectStorageResult> {
  const allowed = gate(context, caller);
  if (!allowed.ok) return allowed;
  const head = allowed.value;
  if (head === undefined || !holdsDatabase(head)) return { ok: true, value: { tables: [] } };
  return { ok: true, value: { tables: [...(await context.runtime.readTables(head.id))] } };
}

export type ReadRowsInput = { readonly table: string; readonly page: Page };
/** A row holds open JSON, so the page crosses RPC as stored-wire.ts's text. */
export type ReadRowsResult = Result<Wire<RowPage>, Denied | Unreadable>;

/** One page of one table's rows, in a stable order, read-only. */
export async function readRows(
  context: ObjectContext,
  caller: ActorCaller,
  { table, page }: ReadRowsInput,
): Promise<ReadRowsResult> {
  const allowed = gate(context, caller);
  if (!allowed.ok) return allowed;
  const head = allowed.value;
  if (head === undefined || !holdsDatabase(head)) return { ok: false, error: noTable(table) };
  try {
    return {
      ok: true,
      value: encode(RowPage, await context.runtime.readRows(head.id, table, page)),
    };
  } catch (error) {
    // The runtime answers a caller's mistake as a RangeError naming it (runtime/facets.ts).
    if (!(error instanceof RangeError)) throw error;
    return {
      ok: false,
      error:
        error.message === "no-such-table"
          ? noTable(table)
          : {
              error: "invalid-request",
              path: "cursor",
              message:
                "This cursor is not one the host gave out. Send nextCursor from the previous page unchanged, or start again without a cursor.",
            },
    };
  }
}

function noTable(table: string): Unreadable {
  return {
    error: "invalid-request",
    path: "table",
    message: `The artifact's database has no table ${table}. inspect_storage lists its tables.`,
  };
}
