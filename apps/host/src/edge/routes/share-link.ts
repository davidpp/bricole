import { LinkPassword, parseArtifactId, shareablePath, type ArtifactId } from "@bricole/protocol";
import { Hono, type Context } from "hono";
import { appsDomainOf, viewOrigin } from "../../domain/origins";
import { secretPattern } from "../../domain/secret";
import { clientKey } from "../../domain/share-link";
import { artifactObject } from "../dispatch";
import type { HostEnv } from "../env";
import { authenticate, callerOf } from "../identity/authenticate";
import { organizationHost } from "../identity/organization-policy";
import { credentialDigest, randomSecret } from "../identity/secret";
import { hostVisit, setHostVisit } from "../identity/visit-cookie";
import { formFields, readBounded } from "../oauth/bounded-body";
import { acceptsHtml } from "../respond";
import { safeNext } from "./session";
import { shellAssets } from "../shell/assets";
import { memberPage, openerPage, visitorPage, visitPolicy } from "../shell/visit";

/**
 * A share link's host pages: `/s/{id}` serves the opener, or the app for a live
 * visit, and its POST exchanges the link's secret, then its password, for the visit cookie. They
 * act on no actor, so they are pages, not operations. Neither the secret nor the password is ever
 * in a URL the server sees: the secret lives in the link's fragment and travels in a POST body.
 */
export const shareLinks = new Hono<HostEnv>();

/** The most an exchange may weigh: a 43-character secret and a password, URL-encoded. */
const formBytes = 4 * 1024;

/** The longest password a link can have, as the operation that sets one checks it. */
const passwordLimit = LinkPassword.maxLength ?? Number.POSITIVE_INFINITY;

/** No page here passes its address on: the link is in it. */
const noReferrer = { "Referrer-Policy": "no-referrer" };

/** The same answer for a wrong secret, a link that is off and one that expired: no oracle. */
const linkBroken = () =>
  Response.json(
    {
      error: "not-found",
      message: "This link doesn't work. Ask whoever shared it for a new one.",
    },
    { status: 404, headers: noReferrer },
  );

/** Whether the signed-in browser's own grant opens the artifact, which beats any visit. */
async function isMember(c: Context<HostEnv>, artifact: ArtifactId): Promise<boolean> {
  const auth = await authenticate(c);
  if (auth?.presented !== "session") return false;
  return (await artifactObject(c.env, artifact).discover(callerOf(auth), {})).ok;
}

shareLinks.get("/s/:artifactId", async (c) => {
  const nonce = randomSecret();
  const id = parseArtifactId(c.req.param("artifactId"));
  for (const [name, value] of Object.entries(noReferrer)) c.header(name, value);
  if (id.ok) {
    if (await isMember(c, id.value)) {
      c.header("Content-Security-Policy", visitPolicy(nonce, "member"));
      return c.html(memberPage(nonce, id.value));
    }
    const visit = await hostVisit(c, id.value);
    const appsDomain = appsDomainOf(c.env.APPS_DOMAIN);
    if (
      visit !== undefined &&
      appsDomain !== undefined &&
      (await artifactObject(c.env, id.value).visitEnds(visit)) !== undefined
    ) {
      const app = viewOrigin(
        new URL(c.req.url).protocol,
        appsDomain,
        id.value,
        c.env.APPS_LABEL_SUFFIX,
      );
      // The title for the bar, read as the visit itself reads the artifact.
      const [found, assets, auth] = await Promise.all([
        artifactObject(c.env, id.value).discover(
          { visit: { cookie: "host", digest: visit }, credential: { kind: "link" } },
          {},
        ),
        shellAssets(c.env, c.req.url),
        authenticate(c),
      ]);
      const path = safeNext(c.req.query("path"), "/");
      c.header("Content-Security-Policy", visitPolicy(nonce, "visitor", app));
      return c.html(
        visitorPage({
          nonce,
          artifact: id.value,
          title: found.ok ? found.value.artifact.title : "Shared page",
          path: shareablePath(path) ? path : "/",
          appOrigin: app,
          assets,
          signedIn: auth?.presented === "session",
        }),
      );
    }
  }
  c.header("Content-Security-Policy", visitPolicy(nonce, "opener"));
  return c.html(openerPage(nonce));
});

/**
 * The exchange: the host's own Origin, as `/__bricole/enter` takes only the host's, which is the
 * form's CSRF guard, since a visitor has no session to bind a token to. A live visit cookie
 * presented with the secret keeps its visit and starts no other.
 */
shareLinks.post("/s/:artifactId", async (c) => {
  const url = new URL(c.req.url);
  if (c.req.header("Origin") !== url.origin)
    return Response.json(
      { error: "forbidden", message: "Open the link from Bricole's own page." },
      { status: 403, headers: noReferrer },
    );
  const id = parseArtifactId(c.req.param("artifactId"));
  if (!id.ok || organizationHost(c.env)) return linkBroken();
  const read = await readBounded(c.req.raw, formBytes);
  const form = read.ok ? await formFields(c.req.raw, read.value) : undefined;
  const secret = form?.get("secret");
  const password = form?.get("password");
  if (typeof secret !== "string" || !secretPattern.test(secret)) return linkBroken();
  // No link's password is longer, so one that is can never match: refused before the object, it
  // neither counts against the throttle nor costs a derivation.
  if (typeof password === "string" && password.length > passwordLimit)
    return Response.json(
      {
        error: "invalid-request",
        message: `A link's password is at most ${passwordLimit} characters.`,
      },
      { status: 400, headers: noReferrer },
    );
  const cookie = randomSecret();
  const presented = await hostVisit(c, id.value);
  const exchanged = await artifactObject(c.env, id.value).exchangeLink({
    secret,
    ...(typeof password === "string" && password !== "" ? { password } : {}),
    client: await credentialDigest(clientKey(c.req.header("CF-Connecting-IP"))),
    visit: await credentialDigest(cookie),
    ...(presented === undefined ? {} : { presented }),
  });
  if (exchanged.ok) {
    if (exchanged.value.started) setHostVisit(c, id.value, cookie, exchanged.value.expiresAt);
    return c.body(null, 204, noReferrer);
  }
  switch (exchanged.error.error) {
    case "not-found":
      return linkBroken();
    case "password":
      return Response.json(
        {
          error: "password",
          wrong: exchanged.error.wrong,
          message: exchanged.error.wrong
            ? "That password isn't right."
            : "This link needs its password too.",
        },
        { status: 401, headers: noReferrer },
      );
    case "throttled": {
      const seconds = Math.max(
        1,
        Math.ceil((Date.parse(exchanged.error.retryAt) - Date.now()) / 1000),
      );
      return Response.json(
        { error: "throttled", message: "Too many wrong passwords. Try again later." },
        { status: 429, headers: { ...noReferrer, "Retry-After": String(seconds) } },
      );
    }
  }
});

/**
 * `/a/{id}` stays the members' page. Where it would send a browser to sign in or say not found,
 * and the browser holds a visit cookie for the artifact, it goes to `/s/{id}` instead;
 * the shell's own route answers every other request.
 */
shareLinks.get("/a/:artifactId", async (c, next) => {
  const id = parseArtifactId(c.req.param("artifactId"));
  if (!id.ok || !acceptsHtml(c.req.header("Accept"))) return next();
  if ((await hostVisit(c, id.value)) === undefined || (await isMember(c, id.value))) return next();
  return c.redirect(`/s/${id.value}`, 303);
});
