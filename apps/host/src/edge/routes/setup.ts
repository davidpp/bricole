import { errorStatus, type ErrorCode } from "@bricole/protocol";
import { Hono, type Context } from "hono";
import type { HostEnv } from "../env";
import { csrfRefusal, csrfToken } from "../identity/csrf";
import { organizationHost } from "../identity/organization-policy";
import { credentialDigest } from "../identity/secret";
import { sessionActor } from "../identity/session";
import { directory } from "../identity/store";
import { formFields, readBounded } from "../oauth/bounded-body";
import { acceptsHtml, bearerChallenge, errorResponse } from "../respond";
import { renderConsentErrorPage } from "../shell/consent";
import { renderNotFoundPage } from "../shell/notices";
import { renderSetupPage, setupCodeLength, setupPath } from "../shell/setup";

/**
 * The first-admin claim: a signed-in person pastes the setup code the installer
 * printed, and becomes the host's admin if nobody has been one. Only a browser session can claim,
 * through a form that carries this host's Origin and the session's csrf field. The route answers
 * 404 for good once the host has had an admin, and while SETUP_CODE is unset or too short to be
 * one, so an empty secret never matches.
 */
export const setup = new Hono<HostEnv>();

/**
 * The setup code, or undefined when it is unset or outside the lengths the form's field takes: at
 * least 32 characters, so an empty or short secret never matches, and at most what the field holds.
 */
function setupCode(env: Env): string | undefined {
  // Deployed, an unset secret is absent even though the generated type says string.
  const code = env.SETUP_CODE ?? "";
  return code.length >= setupCodeLength.min && code.length <= setupCodeLength.max
    ? code
    : undefined;
}

/** Whether `sent` is the setup code, compared as digests so neither content nor length leaks. */
async function matches(sent: string, code: string): Promise<boolean> {
  const [a, b] = await Promise.all([credentialDigest(sent), credentialDigest(code)]);
  const encoder = new TextEncoder();
  return crypto.subtle.timingSafeEqual(encoder.encode(a), encoder.encode(b));
}

/** The longest form a claim sends: the csrf field and a code. */
const formBytes = 4 * 1024;

function refused(
  c: Context<HostEnv>,
  code: Extract<ErrorCode, "not-found" | "unauthenticated" | "forbidden" | "csrf" | "too-large">,
  message: string,
  body: readonly string[],
  actorLabel?: string,
): Response {
  if (!acceptsHtml(c.req.header("Accept"))) return errorResponse(code, message);
  if (code === "not-found") return c.html(renderNotFoundPage({ actorLabel }), 404);
  return c.html(
    renderConsentErrorPage({ title: "Nothing changed", body, actorLabel }),
    errorStatus(code) as 400 | 401 | 403 | 413,
    code === "unauthenticated" ? bearerChallenge : {},
  );
}

/**
 * The setup code while the host's setup is open: set, and the host has never had an admin. An
 * organization's workspace never has one to claim.
 */
async function openCode(env: Env): Promise<string | undefined> {
  if (organizationHost(env)) return undefined;
  const code = setupCode(env);
  return code !== undefined && !(await directory(env).setupClosed()) ? code : undefined;
}

const nothingToClaim = (c: Context<HostEnv>, actorLabel?: string) =>
  refused(c, "not-found", "There is no setup to claim on this host.", [], actorLabel);

const bearerRefused = (c: Context<HostEnv>) =>
  refused(
    c,
    "forbidden",
    "Only a signed-in browser can claim this host. A bearer credential cannot.",
    ["Open this page in the browser you signed in with."],
  );

setup.get(setupPath, async (c) => {
  if ((await openCode(c.env)) === undefined) return nothingToClaim(c);
  if (c.req.header("Authorization") !== undefined) return bearerRefused(c);
  const signedIn = await sessionActor(c);
  if (signedIn === undefined)
    return c.redirect(`/auth/sign-in?next=${encodeURIComponent(setupPath)}`, 303);
  return c.html(
    renderSetupPage({ actorLabel: signedIn.actor.label, csrf: (await csrfToken(c)) ?? "" }),
  );
});

setup.post(setupPath, async (c) => {
  const code = await openCode(c.env);
  if (code === undefined) return nothingToClaim(c);
  if (c.req.header("Authorization") !== undefined) return bearerRefused(c);
  const signedIn = await sessionActor(c);
  const signedOut = () =>
    refused(c, "unauthenticated", "Sign in, then open /setup again.", [
      "Your session ended, so nothing changed.",
      "Sign in and open this page again.",
    ]);
  if (signedIn === undefined) return signedOut();
  const label = signedIn.actor.label;
  const read = await readBounded(c.req.raw, formBytes);
  if (!read.ok)
    return refused(
      c,
      "too-large",
      "This form is at most 4 KiB.",
      ["The form was larger than the page sends, so nothing changed."],
      label,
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
      label,
    );
  const sent = form.get("code");
  if (typeof sent !== "string" || !(await matches(sent.trim(), code))) {
    if (!acceptsHtml(c.req.header("Accept")))
      return errorResponse("forbidden", "That is not this host's setup code.");
    return c.html(
      renderSetupPage({ actorLabel: label, csrf: (await csrfToken(c)) ?? "", wrongCode: true }),
      403,
    );
  }
  const claimed = await directory(c.env).claimFirstAdmin(signedIn.actor.id, signedIn.session);
  if (claimed.ok) return c.redirect("/people", 303);
  return claimed.error.error === "credential-ended" ? signedOut() : nothingToClaim(c, label);
});
