import { operation } from "@bricole/protocol";
import { decideRows } from "../../domain/gate";
import { listArtifacts as listed } from "../catalog/list";
import { callerOf } from "../identity/authenticate";
import type { Handler } from "./handler";
import { refusal } from "./refusal";

const gate = operation("listArtifacts").gate;

/** What a page's listing answers until its viewer or an admin allows it. */
export const pageNotAllowed =
  "This page is not allowed to list your artifacts. Allow it in the bar above the page.";

/**
 * The caller's listing, from the directory's index in one call. A row is
 * listed only while its membership stands, which removal takes down first, so every row is one the
 * caller holds artifact.read on. Each row names all of the artifact's owners, in the order they
 * joined.
 */
export const listArtifacts: Handler<"listArtifacts"> = async ({
  env,
  auth,
  input,
  fromArtifact,
}) => {
  // The shell relays a page's listing with the viewer's session: no other credential.
  if (fromArtifact !== undefined && auth.credential.kind !== "session")
    return {
      ok: false,
      error: {
        error: "forbidden",
        message:
          "A listing relayed from an artifact's page is taken only with a browser session. Agents list without Bricole-From-Artifact.",
      },
    };
  // A delegated token must carry the read scope before the directory is asked at all.
  const allowed = decideRows(gate.action, auth.credential);
  if (!allowed.ok) {
    const { error, headers } = refusal(allowed.error);
    if (error.error !== "insufficient_scope") throw new Error("a scope refusal changed code");
    return { ok: false, error, ...(headers === undefined ? {} : { headers }) };
  }
  const page = await listed(
    env,
    auth.actor.id,
    input.query,
    fromArtifact === undefined ? undefined : { artifact: fromArtifact, caller: callerOf(auth) },
  );
  if (!page.ok && page.error === "not-allowed")
    return { ok: false, error: { error: "forbidden", message: pageNotAllowed } };
  if (!page.ok && page.error === "sort-mismatch")
    return {
      ok: false,
      error: {
        error: "invalid-request",
        message:
          "This cursor was given out for another sort. Send it with the sort of the page it came from, or start again without a cursor.",
        issues: [{ path: "cursor", message: "issued for another sort" }],
      },
    };
  return page.ok
    ? { ok: true, status: 200, json: page.value }
    : {
        ok: false,
        error: {
          error: "invalid-request",
          message:
            "This cursor is not one the host gave out. Send nextCursor from the previous page unchanged, or start again without a cursor.",
          issues: [{ path: "cursor", message: "not a cursor this host gave out" }],
        },
      };
};
