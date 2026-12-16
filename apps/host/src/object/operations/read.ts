import type { BaseState, ErrorBody, Manifest, Result, Revision } from "@bricole/protocol";
import { channelMissing } from "./stored-advance";
import { readBaseState } from "./stored-base";
import { decideArtifact } from "../../domain/gate";
import type { ObjectContext } from "../context";
import type { ActorCaller, Denied } from "../rpc";
import {
  headBindings,
  readArtifactHead,
  readHeadManifest,
  readHeadRevision,
  readServedManifest,
  readStoredRevision,
  viewOf,
  type ArtifactView,
} from "./stored-bundles";
import { encode, revisionRecord, type Wire } from "./stored-wire";
import { readProperties } from "./stored-properties";
import { roleOf } from "./stored";

// The reads a client needs to publish and roll back: a revision's fields and manifest, never its
// bytes. Anyone holding artifact.read may read them; bytes need artifact.publish.

export type ReadInput = Record<string, never>;
export type ReadResult = Result<
  {
    revision: Wire<ArtifactView>;
    properties: ReturnType<typeof readProperties>;
    /** For a based head: what it serves now. */
    baseState?: BaseState;
  },
  Denied
>;

function decideRead(sql: SqlStorage, caller: ActorCaller) {
  return decideArtifact("artifact.read", roleOf(sql, caller), caller.credential, headBindings(sql));
}

/** The head's fields and manifest, never bytes. */
export async function read(
  context: ObjectContext,
  caller: ActorCaller,
  _input: ReadInput,
): Promise<ReadResult> {
  const { sql } = context.storage;
  const allowed = decideRead(sql, caller);
  if (!allowed.ok) return allowed;
  const stored = readHeadRevision(sql);
  if (stored === undefined) return { ok: false, error: { error: "not-found" } };
  const baseState =
    stored.base === undefined
      ? undefined
      : readBaseState(
          sql,
          readServedManifest(sql, stored.revision)?.shadowed ?? [],
          channelMissing(context.state, stored.revision),
        );
  return {
    ok: true,
    value: {
      revision: encode(revisionRecord, await viewOf(context, stored)),
      properties: readProperties(sql),
      ...(baseState === undefined ? {} : { baseState }),
    },
  };
}

export type ReadListingResult = Result<
  { readonly listing: Manifest["listing"] },
  Denied | ErrorBody<"not-found">
>;

/**
 * The listing the head asks for as it serves: its own, or for a based head
 * its served base revision's, absent while that is not held. Not a read of the revision, whose
 * manifest stays what its publisher sent, so it has no operation: the Allow form compares what the
 * bar showed with it.
 */
export function readListing(context: ObjectContext, caller: ActorCaller): ReadListingResult {
  const { sql } = context.storage;
  const allowed = decideRead(sql, caller);
  if (!allowed.ok) return allowed;
  return listingAsked(sql) ?? { ok: false, error: { error: "not-found" } };
}

/**
 * The same, with no caller: for an admin's host-wide grant, which listing.grant gates before the
 * edge asks, on an artifact the admin may not open. It answers only the request, never the head.
 */
export function listingAsked(sql: SqlStorage) {
  return readArtifactHead(sql) === undefined
    ? undefined
    : { ok: true as const, value: { listing: readHeadManifest(sql)?.listing } };
}

export type ReadRevisionInput = { readonly revision: Revision };
export type ReadRevisionResult = Result<Wire<ArtifactView>, Denied | ErrorBody<"not-found">>;

/** One saved revision, as read answers the head. */
export async function readRevision(
  context: ObjectContext,
  caller: ActorCaller,
  input: ReadRevisionInput,
): Promise<ReadRevisionResult> {
  const { sql } = context.storage;
  const allowed = decideRead(sql, caller);
  if (!allowed.ok) return allowed;
  const stored = readStoredRevision(sql, input.revision);
  if (stored === undefined) {
    const head = readArtifactHead(sql)?.head;
    return {
      ok: false,
      error: {
        error: "not-found",
        message: `This artifact has no revision ${input.revision}${head === undefined ? "" : `; its head is revision ${head}`}.`,
      },
    };
  }
  return { ok: true, value: encode(revisionRecord, await viewOf(context, stored)) };
}
