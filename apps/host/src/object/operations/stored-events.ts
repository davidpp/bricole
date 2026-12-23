import {
  Fact,
  type Action,
  type ActorId,
  type ConnectionId,
  type FactCredential,
  type FactRecord,
  type FactType,
  type Revision,
  type ToolOutcome,
} from "@bricole/protocol";
import { canonicalJson } from "../../domain/manifest";
import type { ActorCaller } from "../rpc";
import { selectEventsAfter } from "../storage/event-read";
import { insertEvent } from "../storage/event-write";

// The event log as the operations write and read it. Each operation records its fact
// inside the transaction of the change, so the fact commits if and only if the change does.

/** Who a fact names: the actor, its connection, and the credential it presented. */
export type Attribution = {
  readonly actor: ActorId;
  readonly via?: ConnectionId;
  readonly credential: FactCredential;
};

export function attributionOf(caller: ActorCaller): Attribution {
  return {
    actor: caller.actor,
    credential: caller.attested,
    ...(caller.via === undefined ? {} : { via: caller.via }),
  };
}

/** Appends `fact` by `by`, stamped now, and returns its seq. Call it inside the change's transaction. */
export function recordFact(sql: SqlStorage, by: Attribution, fact: FactRecord): number {
  return insertEvent(sql, {
    at: new Date().toISOString(),
    type: fact.type,
    actor: by.actor,
    via: by.via ?? null,
    credential: canonicalJson(by.credential),
    refs: canonicalJson(fact.refs),
  });
}

/**
 * Records a tool call around `run`, which calls app code: `tool.called` in its own transaction
 * before, and `tool.finished` naming that call's seq with the outcome after, a throw included as
 * `unavailable`, which rethrows. App code writes its own database, so no transaction can hold both
 * the call and its effects; a call whose finish is missing, as after the object fails mid-call,
 * reads as an unknown outcome.
 */
export async function recordToolCall<T>(
  storage: DurableObjectStorage,
  by: Attribution,
  tool: string,
  revision: Revision,
  run: () => Promise<readonly [T, ToolOutcome]>,
): Promise<T> {
  const call = storage.transactionSync(() =>
    recordFact(storage.sql, by, { type: "tool.called", refs: { tool, revision } }),
  );
  const finished = (outcome: ToolOutcome) =>
    storage.transactionSync(() =>
      recordFact(storage.sql, by, { type: "tool.finished", refs: { call, tool, outcome } }),
    );
  let result: readonly [T, ToolOutcome];
  try {
    result = await run();
  } catch (error) {
    finished("unavailable");
    throw error;
  }
  finished(result[1]);
  return result[0];
}

/** An attribution kept until its fact is recorded, as a grant removal's reservation keeps it. */
export function encodeAttribution(by: Attribution): string {
  return canonicalJson(by);
}

const StoredAttribution = Fact.options[0].pick({ actor: true, via: true, credential: true });

export function decodeAttribution(text: string): Attribution {
  const { actor, via, credential } = StoredAttribution.parse(JSON.parse(text));
  return { actor, credential, ...(via === undefined ? {} : { via }) };
}

/**
 * The action a caller needs to see a fact of each type, beyond listEvents' own artifact.read: what
 * it would need to read the same thing elsewhere. A tool call's fact needs artifact.publish, as the
 * artifact's logs do.
 */
export const factAction: { readonly [T in FactType]: Action } = {
  "revision.published": "artifact.read",
  "revision.rolled-back": "artifact.read",
  "grant.set": "people.list",
  "grant.removed": "people.list",
  "comment.posted": "comments.read",
  "comment.resolved": "comments.read",
  "comment.reopened": "comments.read",
  "website.released": "artifact.read",
  "website.offline": "artifact.read",
  "property.set": "artifact.read",
  "artifact.deleted": "artifact.read",
  "tool.called": "artifact.publish",
  "tool.finished": "artifact.publish",
  // Who opened the artifact to anyone with its link, as for the public website.
  "link.enabled": "artifact.read",
  "link.reset": "artifact.read",
  "link.disabled": "artifact.read",
  "link.password.set": "artifact.read",
  "link.password.cleared": "artifact.read",
  "workspace-access.set": "artifact.read",
  "workspace-access.removed": "artifact.read",
  // Which revision a base releases or an instance serves, as for the head and its website.
  "release.moved": "artifact.read",
  "release.removed": "artifact.read",
  "base.moved": "artifact.read",
  "base.blocked": "artifact.read",
};

/** The first `limit` facts after `after`, in seq order. A row that fails to parse is corrupt storage. */
export function factsAfter(sql: SqlStorage, after: number, limit: number): Fact[] {
  return selectEventsAfter(sql, after, limit).map((row) =>
    Fact.parse({
      seq: row["seq"],
      at: row["at"],
      type: row["type"],
      actor: row["actor"],
      ...(row["via"] === null ? {} : { via: row["via"] }),
      credential: JSON.parse(String(row["credential"])),
      refs: JSON.parse(String(row["refs"])),
    }),
  );
}
