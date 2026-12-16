import type { Fact, ListedFact, ListEventsQuery, Result } from "@bricole/protocol";
import { decideArtifact, keepsRow } from "../../domain/gate";
import type { ObjectContext } from "../context";
import type { ActorCaller, Denied } from "../rpc";
import { roleOf } from "./stored";
import { factAction, factsAfter } from "./stored-events";

// The artifact's event log, read by cursor. Writing is each operation's own, in the
// transaction of its change, through stored-events.ts.

export type ListEventsInput = { readonly query: ListEventsQuery };
export type ListEventsResult = Result<
  { readonly events: readonly ListedFact[]; readonly next: number },
  Denied
>;

/**
 * The fact without its IDs of who acted how: the connection it came through and the credential's
 * own, which listing anywhere else takes credentials.manage. Its kind stays.
 */
function withoutCredentialIds(fact: Fact): ListedFact {
  const listed: ListedFact = { ...fact, credential: { kind: fact.credential.kind } };
  delete listed.via;
  return listed;
}

/**
 * The facts after `after` that this caller may see, in seq order, with `next` the last seq the
 * page scanned: a fact the caller may not see is left out but still moves the cursor, so a page of
 * hidden facts answers no events and a later next, never the same page again. Only a caller
 * holding artifact.publish sees each fact's `via` and credential IDs.
 */
export async function listEvents(
  context: ObjectContext,
  caller: ActorCaller,
  input: ListEventsInput,
): Promise<ListEventsResult> {
  const { sql } = context.storage;
  const { after, limit } = input.query;
  return context.storage.transactionSync((): ListEventsResult => {
    const role = roleOf(sql, caller);
    const decision = decideArtifact("artifact.read", role, caller.credential, []);
    if (!decision.ok) return { ok: false, error: decision.error };
    const scanned = factsAfter(sql, after, limit);
    const visible = scanned.filter((fact) =>
      keepsRow(factAction[fact.type], role, caller.credential),
    );
    const events = keepsRow("artifact.publish", role, caller.credential)
      ? visible
      : visible.map(withoutCredentialIds);
    return { ok: true, value: { events, next: scanned.at(-1)?.seq ?? after } };
  });
}
