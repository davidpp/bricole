import { revisionEtag, type ArtifactId, type ErrorBody, type Revision } from "@bricole/protocol";
import {
  decode,
  publishRecord,
  revisionRecord,
  type PublishRecord,
  type RevisionRecord,
  type Wire,
} from "../../object/operations/stored-wire";
import type { Denied } from "../../object/rpc";
import { refusal } from "./refusal";

// What the bundle operations' handlers share: a revision's stable address, which only the edge can
// form, and the gate's decision as an answer.

function addressed<V extends { readonly id: ArtifactId; readonly revision: Revision }>(
  url: URL,
  view: V,
): { readonly json: V & { readonly url: string }; readonly etag: string } {
  return {
    json: { ...view, url: new URL(`/a/${view.id}`, url).href },
    etag: revisionEtag(view.revision),
  };
}

/**
 * A revision on the wire: the object's record, parsed by the public answer schema now that it
 * crosses into the edge, with its `url` `/a/{id}` and its ETag.
 */
export function revisionAnswer(url: URL, sent: Wire<RevisionRecord>) {
  return addressed(url, decode(revisionRecord, sent));
}

/** A publish's answer on the wire, as revisionAnswer forms a revision's. */
export function publishAnswer(url: URL, sent: Wire<PublishRecord>) {
  return addressed(url, decode(publishRecord, sent));
}

/**
 * The gate's decision as these handlers answer it, rendered by refusal(). None of these operations
 * requires a binding, so the gate cannot answer live-off for them.
 */
export function denied(decision: Denied): {
  readonly ok: false;
  readonly error: ErrorBody<"not-found" | "forbidden" | "insufficient_scope">;
  readonly headers?: Readonly<Record<string, string>>;
} {
  const answer = refusal(decision);
  const body = answer.error;
  if (body.error === "live-off") throw new Error("an operation without requires answered live-off");
  return answer.headers === undefined
    ? { ok: false, error: body }
    : { ok: false, error: body, headers: answer.headers };
}
