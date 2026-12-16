import { RowPage } from "@bricole/protocol";
import { decode } from "../../object/operations/stored-wire";
import { artifactObject } from "../dispatch";
import { callerOf } from "../identity/authenticate";
import type { Handler } from "./handler";
import { refusedUnlessLive } from "./refused";

/** One page of one table's rows, read-only. */
export const readRows: Handler<"readRows"> = async ({ env, auth, input }) => {
  const result = await artifactObject(env, input.path.artifact).readRows(callerOf(auth), {
    table: input.path.table,
    page: input.query,
  });
  if (result.ok) return { ok: true, status: 200, json: decode(RowPage, result.value) };
  if (result.error.error !== "invalid-request") return refusedUnlessLive(result.error);
  const { path, message } = result.error;
  return { ok: false, error: { error: "invalid-request", message, issues: [{ path, message }] } };
};
