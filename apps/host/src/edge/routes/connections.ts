import {
  ConnectionId,
  errorStatus,
  type ConnectionListing,
  type ErrorCode,
} from "@bricole/protocol";
import { Hono, type Context } from "hono";
import type { HostEnv } from "../env";
import { csrfRefusal } from "../identity/csrf";
import { sessionActor } from "../identity/session";
import { directory } from "../identity/store";
import { formFields, readBounded } from "../oauth/bounded-body";
import { forgetGrants } from "../oauth/grants";
import { acceptsHtml, bearerChallenge, errorResponse } from "../respond";
import { renderConsentErrorPage } from "../shell/consent";

/**
 * A person disconnecting their own agents. Only a browser session can: no bearer
 * credential, `pat_` or delegated, lists or revokes connections, so an agent can neither hide nor
 * keep its own access. The page that posts here is the Connected agents page at /connections.
 */
export const connections = new Hono<HostEnv>();

/** The most a disconnect form may weigh: a CSRF token and one connection ID. */
const formBytes = 16 * 1024;

/** A refusal, as a short page for a browser and the error body for anything else. */
function refused(
  c: Context<HostEnv>,
  code: Extract<
    ErrorCode,
    "unauthenticated" | "forbidden" | "csrf" | "invalid-request" | "not-found"
  >,
  message: string,
  page: { readonly title: string; readonly body: readonly string[] },
  actorLabel?: string,
): Response {
  if (!acceptsHtml(c.req.header("Accept"))) return errorResponse(code, message);
  return c.html(
    renderConsentErrorPage({ ...page, actorLabel }),
    errorStatus(code) as 400 | 401 | 403 | 404,
    code === "unauthenticated" ? bearerChallenge : {},
  );
}

const backToList = "Go back to Connected agents and try again.";

/** No live session, before the form is read or by the time the revoke ran: nothing changed. */
function signedOut(c: Context<HostEnv>): Response {
  return refused(c, "unauthenticated", "Sign in to disconnect your agents.", {
    title: "You’re signed out",
    body: ["Your session ended, so nothing was disconnected.", "Sign in and try again."],
  });
}

/**
 * Form fields `csrf`, and `connection`, one `con_` ID. Without `connection` every connection the
 * person still has is revoked, idle ones included. A success answers 303 to /connections. The
 * request must carry this host's `Origin` and the session's CSRF token, as the consent POST does.
 */
connections.post("/connections/disconnect", async (c) => {
  if (c.req.header("Authorization") !== undefined)
    return refused(
      c,
      "forbidden",
      "Only a signed-in browser can disconnect agents. A bearer credential, pat_ or delegated, cannot revoke connections.",
      {
        title: "Nothing was disconnected",
        body: ["Disconnecting agents works only from this site’s Connected agents page."],
      },
    );
  const signedIn = await sessionActor(c);
  if (signedIn === undefined) return signedOut(c);
  const { actor } = signedIn;
  // The revoke checks this session again in its own transaction: a disconnect sent before a
  // disable must not revoke connections the person made after an enable.
  const by = { session: signedIn.session };
  const read = await readBounded(c.req.raw, formBytes);
  const form = read.ok ? await formFields(c.req.raw, read.value) : undefined;
  const csrf = form?.get("csrf");
  if (
    form === undefined ||
    (await csrfRefusal(c, typeof csrf === "string" ? csrf : "")) !== undefined
  )
    return refused(
      c,
      "csrf",
      "A disconnect needs this host's Origin and the page's csrf field.",
      {
        title: "Nothing was disconnected",
        body: [
          "The request didn’t come from this site’s own page, so nothing changed.",
          backToList,
        ],
      },
      actor.label,
    );
  // Only a field that is absent means every connection: an empty or repeated one is a mistake, and
  // must not turn into "disconnect all".
  const named = form.getAll("connection");
  let revoked: readonly ConnectionListing[];
  if (named.length === 0) {
    const all = await directory(c.env).revokeConnections(actor.id, by);
    if (!all.ok) {
      if (all.error.error === "credential-ended") return signedOut(c);
      throw new Error("a signed-in actor has no directory row");
    }
    revoked = all.value;
  } else {
    const id = named.length === 1 ? ConnectionId.safeParse(named[0]) : undefined;
    if (id === undefined || !id.success)
      return refused(
        c,
        "invalid-request",
        "connection is one con_ ID, or absent to disconnect every agent.",
        { title: "Nothing was disconnected", body: [backToList] },
        actor.label,
      );
    const one = await directory(c.env).revokeConnection(actor.id, id.data, by);
    if (!one.ok && one.error.error === "credential-ended") return signedOut(c);
    if (!one.ok)
      return refused(
        c,
        "not-found",
        `You have no connection ${id.data}.`,
        { title: "Nothing was disconnected", body: ["That agent isn’t one of yours.", backToList] },
        actor.label,
      );
    revoked = [one.value];
  }
  c.executionCtx.waitUntil(
    forgetGrants(
      c.env,
      new URL(c.req.url).origin,
      actor.id,
      revoked.map((connection) => connection.id),
    ),
  );
  return c.redirect("/connections", 303);
});
