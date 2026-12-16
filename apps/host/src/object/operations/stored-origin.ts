import { keepsRow } from "../../domain/gate";
import type { Caller } from "../rpc";
import { roleOf } from "./stored";
import { readBaseServing, readRecordedBase } from "./stored-base";
import { readArtifactHead } from "./stored-bundles";

// What every request on an artifact's own origin shares, its files in assets.ts, its server code in
// serve.ts and whatever the head does not serve: the grant is met first, before the path is looked
// at, and one answer goes to a caller whose artifact cookie is still live but whose grant is gone,
// so that caller cannot tell which paths exist.

/**
 * A caller with no grant: the same 404 as no artifact, which also clears what the origin kept for
 * this viewer, so whatever an app stored in the browser goes with the access.
 */
export function noGrant(): Response {
  return Response.json(
    {
      error: "not-found",
      message:
        "No artifact with this ID is shared with you. Check the ID, or ask its owner to grant you a role.",
    },
    {
      status: 404,
      headers: { "Clear-Site-Data": '"cache", "storage"', "Cache-Control": "private, no-store" },
    },
  );
}

/** The shared refusal when `caller` holds no grant that reads this artifact, else undefined. */
export function refuseWithoutGrant(sql: SqlStorage, caller: Caller): Response | undefined {
  return keepsRow("artifact.read", roleOf(sql, caller), caller.credential) ? undefined : noGrant();
}

/**
 * Whether the head is based and has never completed a move, so it has nothing to serve: a new
 * instance whose base did not answer, or whose first move waits on migrations.
 */
export function basePending(sql: SqlStorage): boolean {
  return (
    readRecordedBase(sql, readArtifactHead(sql)?.head ?? 0) !== undefined &&
    readBaseServing(sql).serving === undefined
  );
}

/** The app origin's answer while a based head has nothing to serve yet. */
export function basePendingResponse(): Response {
  return Response.json(
    {
      error: "base-pending",
      message:
        "This artifact runs on another artifact's app, which it has not been able to load yet. Its owner can read why in its state; try again shortly.",
    },
    { status: 503, headers: { "Cache-Control": "private, no-store", "Retry-After": "30" } },
  );
}
