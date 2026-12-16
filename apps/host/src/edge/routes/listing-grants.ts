import {
  ArtifactId,
  errorStatus,
  PropertyFilters,
  sameListingScope,
  type ErrorCode,
} from "@bricole/protocol";
import { Hono, type Context } from "hono";
import type { HostEnv } from "../env";
import { servedScope } from "../catalog/list";
import { authenticate, callerOf } from "../identity/authenticate";
import { csrfRefusal } from "../identity/csrf";
import { sessionActor } from "../identity/session";
import { directory } from "../identity/store";
import { formFields, readBounded } from "../oauth/bounded-body";
import { acceptsHtml, bearerChallenge, errorResponse } from "../respond";
import { renderConsentErrorPage } from "../shell/consent";

/**
 * A viewer allowing a page to list their artifacts, or no longer, from the bar above the
 * page or their settings. Only a browser session can: these are forms, not operations, so no bearer
 * credential, `pat_` or delegated, can let a page read a person's listing. An admin's form with
 * `everyone=1` acts on the host-wide grant, under listing.grant.
 */
export const listingGrants = new Hono<HostEnv>();

/** Form fields `csrf`, `artifact`, `scope` (the canonical JSON the bar showed) and optional `everyone=1`. */
export const listingAllowPath = "/listing-grants/allow";
/**
 * Form fields `csrf`, `artifact`, optional `everyone=1`, and optional `return=settings`, which
 * answers with Settings instead of the page: a page the viewer has left would answer 404.
 */
export const listingRevokePath = "/listing-grants/revoke";

/** The most a form may weigh: a CSRF token, an artifact ID and twenty filters. */
const formBytes = 16 * 1024;

const nothing = "Nothing changed";

function refused(
  c: Context<HostEnv>,
  code: Extract<
    ErrorCode,
    "unauthenticated" | "forbidden" | "csrf" | "invalid-request" | "too-large"
  >,
  message: string,
  body: readonly string[],
  actorLabel?: string,
): Response {
  if (!acceptsHtml(c.req.header("Accept"))) return errorResponse(code, message);
  return c.html(
    renderConsentErrorPage({ title: nothing, body, actorLabel }),
    errorStatus(code) as 400 | 401 | 403 | 413,
    code === "unauthenticated" ? bearerChallenge : {},
  );
}

function signedOut(c: Context<HostEnv>): Response {
  return refused(c, "unauthenticated", "Sign in to change which pages can list your artifacts.", [
    "Your session ended, so nothing changed.",
    "Sign in and try again.",
  ]);
}

/**
 * The checks both forms share, in order: no bearer, a live session, this host's Origin with the
 * session's csrf field, and one art_ ID. Answers the refusal, or the session and form.
 */
async function readForm(c: Context<HostEnv>) {
  if (c.req.header("Authorization") !== undefined)
    return refused(
      c,
      "forbidden",
      "Only a signed-in browser can change which pages can list your artifacts. A bearer credential, pat_ or delegated, cannot.",
      ["This works only from the bar above the page, or your settings."],
    );
  const signedIn = await sessionActor(c);
  if (signedIn === undefined) return signedOut(c);
  const read = await readBounded(c.req.raw, formBytes);
  if (!read.ok)
    return refused(
      c,
      "too-large",
      "This form is at most 16 KiB.",
      ["The form was larger than the bar sends, so nothing changed."],
      signedIn.actor.label,
    );
  const form = await formFields(c.req.raw, read.value);
  const csrf = form?.get("csrf");
  if (
    form === undefined ||
    (await csrfRefusal(c, typeof csrf === "string" ? csrf : "")) !== undefined
  )
    return refused(
      c,
      "csrf",
      "This form needs this host's Origin and the page's csrf field.",
      ["The request didn’t come from this site’s own page, so nothing changed."],
      signedIn.actor.label,
    );
  const named = form.getAll("artifact");
  const artifact = named.length === 1 ? ArtifactId.safeParse(named[0]) : undefined;
  if (artifact === undefined || !artifact.success)
    return refused(
      c,
      "invalid-request",
      "artifact is one art_ ID.",
      ["Go back to the page and try again."],
      signedIn.actor.label,
    );
  return { signedIn, form, artifact: artifact.data, everyone: form.get("everyone") === "1" };
}

function notAdmin(c: Context<HostEnv>, label: string): Response {
  return refused(
    c,
    "forbidden",
    "Only an admin may allow a page for everyone on this host.",
    ["Your host role doesn’t allow this, so nothing changed."],
    label,
  );
}

/** Back to the page, whose bar shows what holds now. */
const back = (c: Context<HostEnv>, artifact: ArtifactId) => c.redirect(`/a/${artifact}`, 303);

listingGrants.post(listingAllowPath, async (c) => {
  const read = await readForm(c);
  if (read instanceof Response) return read;
  const { signedIn, form, artifact, everyone } = read;
  const label = signedIn.actor.label;
  const sent = form.get("scope");
  let shown: string[] | undefined;
  try {
    const parsed = PropertyFilters.safeParse(
      typeof sent === "string" ? JSON.parse(sent) : undefined,
    );
    shown = parsed.success ? parsed.data : undefined;
  } catch {
    shown = undefined;
  }
  if (shown === undefined)
    return refused(
      c,
      "invalid-request",
      "scope is the JSON list of filters the bar showed.",
      ["Go back to the page and try again."],
      label,
    );
  const notMember = () =>
    refused(
      c,
      "forbidden",
      `You are not a member of ${artifact}.`,
      ["Only someone the page is shared with can allow it."],
      label,
    );
  // The artifact's own head decides what the page asks for now, not the listing index's copy,
  // which a publish or base move reaches a moment later: as it serves, so an instance asks what its
  // base revision asks. A head asking for anything else, or nothing, stores nothing:
  // back on the page, the bar shows what it asks, to allow again.
  const auth = await authenticate(c);
  if (auth === undefined) return signedOut(c);
  const scope = await servedScope(c.env, artifact, callerOf(auth));
  if (scope === undefined) return notMember();
  if (scope === null || !sameListingScope(scope, shown)) return back(c, artifact);
  const allowed = await directory(c.env).allowListing(
    { actor: signedIn.actor.id, session: signedIn.session },
    artifact,
    scope,
    everyone,
  );
  if (allowed.ok) return back(c, artifact);
  switch (allowed.error.error) {
    case "credential-ended":
      return signedOut(c);
    case "not-permitted":
      return notAdmin(c, label);
    case "not-member":
      return notMember();
  }
});

listingGrants.post(listingRevokePath, async (c) => {
  const read = await readForm(c);
  if (read instanceof Response) return read;
  const { signedIn, form, artifact, everyone } = read;
  const revoked = await directory(c.env).revokeListing(
    { actor: signedIn.actor.id, session: signedIn.session },
    artifact,
    everyone,
  );
  // One fixed place to return to, never a URL from the form.
  if (revoked.ok)
    return form.get("return") === "settings" ? c.redirect("/settings", 303) : back(c, artifact);
  return revoked.error.error === "credential-ended"
    ? signedOut(c)
    : notAdmin(c, signedIn.actor.label);
});
