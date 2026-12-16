import type { Grant, Result } from "@bricole/protocol";
import { decideArtifact } from "../../domain/gate";
import type { ObjectContext } from "../context";
import type { ActorCaller, Denied } from "../rpc";
import { listGrants, roleOf } from "./stored";

export type ListPeopleInput = Record<string, never>;
/** Owners first. The edge adds each actor's label and kind, which only the directory knows. */
export type ListPeopleResult = Result<readonly Grant[], Denied>;

/**
 * Who holds a role on this artifact, owners first, for any caller who may list people. Grants
 * carry actor IDs only; the edge names them from the directory.
 */
export async function listPeople(
  context: ObjectContext,
  caller: ActorCaller,
  _input: ListPeopleInput,
): Promise<ListPeopleResult> {
  const { sql } = context.storage;
  const decision = decideArtifact("people.list", roleOf(sql, caller), caller.credential, []);
  if (!decision.ok) return { ok: false, error: decision.error };
  const grants = listGrants(sql);
  return {
    ok: true,
    value: [
      ...grants.filter((grant) => grant.role === "owner"),
      ...grants.filter((grant) => grant.role !== "owner"),
    ],
  };
}
