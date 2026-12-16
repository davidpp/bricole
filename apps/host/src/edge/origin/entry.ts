import { shareablePath, withViewPath, parseArtifactId } from "@bricole/protocol";
import { Hono } from "hono";
import { artifactObject } from "../dispatch";
import type { HostEnv } from "../env";
import { authenticate, callerOf } from "../identity/authenticate";
import { issueEntryTicket } from "../identity/entry-ticket";
import { credentialDigest, randomSecret } from "../identity/secret";
import { hostVisit } from "../identity/visit-cookie";
import { safeNext } from "../routes/session";
import { appsDomainOf, artifactOrigin, viewOrigin } from "../../domain/origins";

/**
 * `GET /a/{id}/entry` on the host origin: the frame's first document. For
 * the signed-in session's actor, with a grant on the artifact, it mints an entry ticket and a form
 * that POSTs it to the artifact's origin, where `/__bricole/enter` spends it for the artifact
 * cookie. Without a grant, a live share-link visit gets a ticket of its own, posted to the artifact's
 * visitor origin instead. The ticket travels in the body, never in a URL. The form submits itself, with a button for
 * a browser without script. `?path=` names where in the app the frame goes next.
 */
export const entry = new Hono<HostEnv>();

const escape = (text: string) =>
  text.replace(
    /[&<>"']/g,
    (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] ?? "",
  );

const page = (title: string, body: string, nonce?: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>${
    nonce === undefined
      ? ""
      : `<style nonce="${nonce}">body{font:16px/1.5 system-ui,sans-serif;margin:2rem;color:#444}</style>`
  }</head><body>${body}</body></html>`;

entry.get("/a/:artifactId/entry", async (c) => {
  const id = parseArtifactId(c.req.param("artifactId"));
  if (!id.ok) return c.html(page("Not found", "<p>There is no such artifact.</p>"), 404);
  const path = safeNext(c.req.query("path"), "/");
  const auth = await authenticate(c);
  const signIn = () =>
    c.html(
      page(
        "Sign in",
        `<p>Sign in to Bricole to open this. <a href="/auth/sign-in?next=${encodeURIComponent(withViewPath(`/a/${id.value}`, shareablePath(path) ? path : "/"))}" target="_top">Sign in</a></p>`,
      ),
      401,
    );
  // A ticket is bound to what it came from: a browser session, or a share-link visit.
  const visit = await hostVisit(c, id.value);
  if (auth?.presented !== "session" && visit === undefined) return signIn();
  // No apps domain, no artifact origin to hand over to: a ticket minted now could never be spent.
  const appsDomain = appsDomainOf(c.env.APPS_DOMAIN);
  if (appsDomain === undefined) {
    console.error("APPS_DOMAIN is not set, so no artifact origin can be entered");
    return c.html(
      page(
        "Not available",
        "<p>This site is not set up to open apps yet. Tell the person who runs it.</p>",
      ),
      503,
    );
  }
  const object = artifactObject(c.env, id.value);
  // The session's grant first, then the visit: a member never enters as a visitor.
  let handover: { readonly field: "ticket" | "visit"; readonly value: string } | undefined;
  if (auth?.presented === "session" && (await object.discover(callerOf(auth), {})).ok) {
    const ticket = await issueEntryTicket(c, auth.actor.id, id.value);
    if (ticket !== undefined) handover = { field: "ticket", value: ticket };
  } else if (visit !== undefined) {
    const ticket = randomSecret();
    if (await object.mintVisitTicket(visit, await credentialDigest(ticket)))
      handover = { field: "visit", value: ticket };
  }
  if (handover === undefined) {
    if (auth?.presented !== "session") return signIn();
    return c.html(page("Not found", "<p>No artifact with this ID is shared with you.</p>"), 404);
  }
  // A visit enters on the visitor origin, never the members'.
  const target = (handover.field === "visit" ? viewOrigin : artifactOrigin)(
    new URL(c.req.url).protocol,
    appsDomain,
    id.value,
    c.env.APPS_LABEL_SUFFIX,
  );
  const nonce = randomSecret();
  c.header(
    "Content-Security-Policy",
    `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; form-action ${target}; frame-ancestors 'self'; base-uri 'none'`,
  );
  // The artifact's origin sees where its entry came from, never this page's path: it tells a frame
  // just back from the entry from one that should run it again (origin/index.ts).
  c.header("Referrer-Policy", "origin");
  return c.html(
    page(
      "Opening",
      `<form method="post" action="${escape(`${target}/__bricole/enter`)}"><input type="hidden" name="${handover.field}" value="${escape(handover.value)}"><input type="hidden" name="path" value="${escape(path)}"><noscript><button type="submit">Open</button></noscript></form><script nonce="${nonce}">document.forms[0].submit()</script>`,
      nonce,
    ),
  );
});
