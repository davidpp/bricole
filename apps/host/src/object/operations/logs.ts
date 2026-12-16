import type { LogPage, Page, Result } from "@bricole/protocol";
import { decideArtifact } from "../../domain/gate";
import type { ObjectContext } from "../context";
import type { ActorCaller, Denied } from "../rpc";
import { roleOf } from "./stored";
import { readHeadCode } from "./stored-runtime";

// What app code logged and its uncaught failures, for whoever may publish the artifact. The runtime
// captured them beside the app and the supervisor keeps them in its own SQLite.

export type ReadLogsInput = { readonly page: Page };
export type BadCursor = {
  readonly error: "invalid-request";
  readonly path: "cursor";
  readonly message: string;
};
export type ReadLogsResult = Result<LogPage, Denied | BadCursor>;

/** One page of log entries, newest first, within retention. */
export async function readLogs(
  context: ObjectContext,
  caller: ActorCaller,
  { page }: ReadLogsInput,
): Promise<ReadLogsResult> {
  const { sql } = context.storage;
  const head = readHeadCode(sql);
  const decision = decideArtifact(
    "artifact.publish",
    roleOf(sql, caller),
    caller.credential,
    head?.bindings ?? [],
  );
  if (!decision.ok) return decision;
  if (head === undefined) return { ok: true, value: { entries: [], nextCursor: null } };
  try {
    return { ok: true, value: await context.runtime.readLogs(head.id, page) };
  } catch (error) {
    // The runtime answers a cursor it never gave as a RangeError (runtime/facets.ts).
    if (!(error instanceof RangeError)) throw error;
    return {
      ok: false,
      error: {
        error: "invalid-request",
        path: "cursor",
        message:
          "This cursor is not one the host gave out. Send nextCursor from the previous page unchanged, or start again without a cursor.",
      },
    };
  }
}
