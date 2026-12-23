import { Context } from "hono";
import { deleteCookie, setCookie } from "hono/cookie";
import { clientKey } from "../domain/share-link";
import { secretPattern } from "../domain/secret";
import type { HostEnv } from "../edge/env";
import { credentialDigest, randomSecret } from "../edge/identity/secret";
import { completeGoogleSignIn } from "../edge/identity/sign-in";
import { formFields, readBounded } from "../edge/oauth/bounded-body";
import { acceptsHtml } from "../edge/respond";
import { safeNext } from "../edge/routes/session";
import { renderNotice } from "../edge/shell/notices";
import { renderDocument } from "../edge/shell/layout";
import { button } from "../edge/shell/ui/button";
import { escapeHtml } from "../edge/shell/ui/html";
import { renderPageHead } from "../edge/shell/ui/page-head";
import { renderWorkspacePicker } from "../edge/shell/workspaces";
import { flowSeconds, identitySeconds, type Tenant } from "./broker-store";
import {
  googleClaims,
  googleIssuer,
  googleReady,
  routedSlug,
  type GoogleProof,
  type Workspace,
} from "./google";
import { lookupHost, registry } from "./registry";
import { hostSlug } from "./registry-store";

type SignIn = Context<HostEnv>;
type Authority = NonNullable<ReturnType<typeof registry>>;
const start = "/auth/oidc";
const callback = start + "/callback/oidc";
const tenantCookie = "__Host-bricole_tenant";
const identityCookie = "__Host-bricole_identity";
const chooserPath = "/workspaces";
const googleCookie = "__Host-bricole_google";
// Google's cross-site top-level GET must carry the broker cookie.
const options = { path: "/", secure: true, httpOnly: true, sameSite: "Lax" } as const;
const policy =
  "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; font-src 'self'; img-src 'self' data:";

function protect(c: SignIn) {
  c.header("Cache-Control", "private, no-store");
  c.header("Referrer-Policy", "no-referrer");
  c.header("Content-Security-Policy", policy + "; style-src 'unsafe-inline'; form-action 'none'");
}

function fail(c: SignIn, status: 400 | 403 | 503 = 400) {
  const [error, message] =
    status === 503
      ? ["unavailable", "Google sign-in is unavailable. Try again in a minute."]
      : status === 403
        ? [
            "forbidden",
            "This Google account can’t open this workspace. Try another account or ask the workspace administrator for access.",
          ]
        : [
            "invalid-request",
            "This sign-in request is no longer valid. Start again in the same browser.",
          ];
  return acceptsHtml(c.req.header("Accept"))
    ? c.html(
        renderNotice({
          title: "Sign-in didn’t go through",
          body: [escapeHtml(message)],
          ...(c.env.MANAGED_GOOGLE && status !== 503
            ? {
                action: {
                  href: "https://" + c.env.MANAGED_GOOGLE + chooserPath,
                  label: "Choose a workspace",
                },
              }
            : {}),
        }),
        status,
      )
    : c.json({ error, message }, status);
}

async function limited(c: SignIn, authority: Authority, id?: string) {
  const client = await credentialDigest(clientKey(c.req.header("CF-Connecting-IP")));
  if (await authority.allowStart(client, id)) return false;
  c.header("Retry-After", "60");
  return true;
}

function originMatches(c: SignIn, url: URL, host: string): boolean {
  return (
    url.origin === "https://" + host &&
    !url.username &&
    !url.password &&
    (c.req.header("Host") ?? url.host).toLowerCase() === host &&
    !c.req.raw.headers.has("Authorization")
  );
}

function readCookie(c: SignIn, name: string) {
  const values = (c.req.header("Cookie") ?? "")
    .split(";")
    .map((pair) => pair.trim())
    .filter((pair) => pair.startsWith(name + "="));
  const value = values[0]?.slice(name.length + 1);
  return values.length === 1 && value && secretPattern.test(value) ? value : undefined;
}

function consumeCookie(c: SignIn, name: string) {
  deleteCookie(c, name, options);
  return readCookie(c, name);
}

function validSlug(env: Env, slug: string): boolean {
  return slug !== "auth" && hostSlug.safeParse(slug).success && routedSlug(env, slug);
}

function matches(
  env: Env,
  tenant: Tenant,
  workspace: Workspace | undefined,
): workspace is Workspace {
  return (
    workspace !== undefined &&
    tenant.id === workspace.id &&
    validSlug(env, workspace.slug) &&
    tenant.host === workspace.slug + "." + env.MANAGED_DOMAIN
  );
}

/**
 * A link to the broker could be forwarded to another browser, letting the sender redeem
 * that person's login. Instead only this tenant page can POST its nonce with this Origin.
 * The independent tenant cookie never leaves this origin.
 */
async function postToBroker(c: SignIn, authority: Authority, id: string, next: string) {
  if (await limited(c, authority, id)) return fail(c, 503);
  const cookie = randomSecret();
  const flow = randomSecret();
  const tenant = {
    id,
    host: c.env.HOST_DOMAIN,
    cookie: await credentialDigest(cookie),
    next: next.length <= 8192 ? next : "/",
    deadline: Date.now() + flowSeconds * 1000,
  };
  if (
    !(await authority.broker({
      put: { stage: "start", tenant },
      digest: await credentialDigest(flow),
    }))
  )
    return fail(c, 503);

  const destination = "https://" + c.env.MANAGED_GOOGLE;
  const nonce = randomSecret();
  setCookie(c, tenantCookie, cookie, { ...options, maxAge: flowSeconds });
  // no-referrer would suppress the Origin needed on POST. Browsers may also check
  // form-action on redirects to Google or back to this host for a remembered identity.
  c.header("Referrer-Policy", "strict-origin");
  c.header(
    "Content-Security-Policy",
    `${policy}; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; form-action 'self' ${destination} ${googleIssuer}`,
  );
  const title = "Signing in to Bricole";
  const main = `${renderPageHead({ title })}
<form id="workspace-sign-in" method="post" action="${escapeHtml(destination + start)}">
<input type="hidden" name="flow" value="${flow}">
<noscript>${button({ type: "submit", label: "Continue with Google" })}</noscript>
</form>
<script nonce="${nonce}">document.getElementById("workspace-sign-in").submit()</script>`;
  return c.html(renderDocument({ title, main, nonce }));
}

export async function tenantOidc(c: SignIn): Promise<Response> {
  protect(c);
  try {
    const env = c.env;
    const id = env.MANAGED_HOST_ID;
    const url = new URL(c.req.url);
    const authority = registry(env);
    if (
      !authority ||
      !id ||
      !googleReady(env) ||
      env.MANAGED_GOOGLE_HOST !== true ||
      c.req.method !== "GET" ||
      !originMatches(c, url, env.HOST_DOMAIN)
    )
      return fail(c);
    if (url.pathname === start) {
      if (
        [...url.searchParams.keys()].some((key) => key !== "next") ||
        url.searchParams.getAll("next").length > 1
      )
        return fail(c);
      return await postToBroker(
        c,
        authority,
        id,
        safeNext(url.searchParams.get("next") ?? undefined, "/"),
      );
    }
    if (url.pathname !== callback || url.search) return fail(c);
    const cookie = consumeCookie(c, tenantCookie);
    if (!cookie) return fail(c);
    const digest = await credentialDigest(cookie);
    const saved = await authority.broker({ take: "redeem", digest });
    if (
      saved?.stage !== "redeem" ||
      saved.tenant.cookie !== digest ||
      saved.tenant.id !== id ||
      saved.tenant.host !== env.HOST_DOMAIN
    )
      return fail(c);
    // Suspension or a revoked invitation between the callback and this GET wins.
    const workspace = await authority.admit(id, saved.proof);
    if (!matches(env, saved.tenant, workspace)) return fail(c, 403);
    return await completeGoogleSignIn(c, saved.proof, workspace, safeNext(saved.tenant.next, "/"));
  } catch {
    return fail(c, 503);
  }
}

function unique(params: URLSearchParams, key: string) {
  const values = params.getAll(key);
  return values.length === 1 ? values[0] : undefined;
}

function authorization(target: URL, origin: string) {
  const params = target.searchParams;
  if (
    target.origin !== googleIssuer ||
    target.username ||
    target.password ||
    target.hash ||
    target.pathname !== "/o/oauth2/v2/auth" ||
    unique(params, "redirect_uri") !== origin + callback ||
    unique(params, "response_type") !== "code" ||
    unique(params, "code_challenge_method") !== "S256" ||
    !unique(params, "client_id") ||
    !unique(params, "nonce") ||
    !unique(params, "code_challenge")
  )
    return undefined;
  return unique(params, "state");
}

async function fromTenant(c: SignIn, authority: Authority): Promise<Tenant | undefined> {
  const body = await readBounded(c.req.raw, 128);
  if (!body.ok) return undefined;
  const fields = await formFields(c.req.raw, body.value);
  const flow = fields?.get("flow");
  if (
    typeof flow !== "string" ||
    !secretPattern.test(flow) ||
    !fields ||
    [...fields.keys()].length !== 1
  )
    return undefined;
  const saved = await authority.broker({ take: "start", digest: await credentialDigest(flow) });
  if (saved?.stage !== "start" || c.req.header("Origin") !== "https://" + saved.tenant.host)
    return undefined;
  return saved.tenant;
}

async function begin(c: SignIn, authority: Authority, url: URL, ip: string) {
  const tenant = c.req.method === "POST" ? await fromTenant(c, authority) : undefined;
  if (c.req.method === "POST" && !tenant) return fail(c);
  // The tenant GET already paid for the single-use POST. Direct discovery starts here.
  if (!tenant && (await limited(c, authority))) return fail(c, 503);
  const chooser = url.pathname === chooserPath;
  const secretId = readCookie(c, identityCookie);
  if (secretId) {
    const remembered = await authority.broker({
      read: "identity",
      digest: await credentialDigest(secretId),
    });
    if (remembered?.stage === "identity")
      return enter(c, authority, remembered.proof, tenant, chooser);
  }
  const started = await c.env.GOOGLE_IDENTITY?.startOidc(ip);
  if (started?.status === 429) c.header("Retry-After", "60");
  if (started?.status !== 200 || !started.url || !started.state) return fail(c, 503);
  const target = new URL(started.url);
  const state = authorization(target, url.origin);
  if (!state) return fail(c, 503);
  const secret = randomSecret();
  const saved = await authority.broker({
    put: {
      stage: "google",
      state,
      stateCookie: started.state,
      tenant,
      ...(chooser && { chooser: true as const }),
    },
    digest: await credentialDigest(secret),
  });
  if (!saved) return fail(c, 503);
  setCookie(c, googleCookie, secret, { ...options, maxAge: flowSeconds });
  return c.redirect(target.href, 303);
}

async function finish(c: SignIn, authority: Authority, url: URL, ip: string) {
  const secret = consumeCookie(c, googleCookie);
  if (!secret) return fail(c);
  const saved = await authority.broker({ take: "google", digest: await credentialDigest(secret) });
  const params = url.searchParams;
  const code = unique(params, "code");
  if (
    saved?.stage !== "google" ||
    unique(params, "state") !== saved.state ||
    !code ||
    params.has("error") ||
    (params.has("iss") && unique(params, "iss") !== googleIssuer)
  )
    return fail(c);

  // Pass only the unambiguous pair; Better Auth still checks its signed state and nonce.
  const query = new URLSearchParams({ code, state: saved.state });
  const result = await c.env.GOOGLE_IDENTITY?.finishOidc("?" + query, saved.stateCookie, ip);
  if (result?.status !== 200) return fail(c, result?.status === 400 ? 400 : 503);
  const parsed = googleClaims.safeParse(result);
  if (!parsed.success) return fail(c, 403);
  const proof = parsed.data;
  const identity = randomSecret();
  const stored = await authority.broker({
    put: { stage: "identity", proof },
    digest: await credentialDigest(identity),
  });
  if (!stored) return fail(c, 503);
  setCookie(c, identityCookie, identity, { ...options, maxAge: identitySeconds });
  if (!saved.tenant) return c.redirect(saved.chooser ? chooserPath : "/", 303);
  return enter(c, authority, proof, saved.tenant, false);
}

// The remembered proof identifies a person, never a workspace grant.
async function enter(
  c: SignIn,
  authority: Authority,
  proof: GoogleProof,
  tenant: Tenant | undefined,
  chooser: boolean,
) {
  const domain = c.env.MANAGED_DOMAIN;
  if (!domain) return fail(c, 503);
  if (!tenant) {
    const workspaces = await authority.discover(proof);
    if (!workspaces.every(({ slug }) => validSlug(c.env, slug))) return fail(c, 503);
    const only = workspaces[0];
    if (!chooser && workspaces.length === 1 && only)
      return c.redirect("https://" + only.slug + "." + domain + start, 303);
    c.header("Referrer-Policy", "strict-origin");
    c.header(
      "Content-Security-Policy",
      policy + "; style-src 'unsafe-inline'; form-action 'self' " + googleIssuer,
    );
    return c.html(
      renderWorkspacePicker({ workspaces, domain, subject: proof.subject, email: proof.email }),
    );
  }
  const workspace = await authority.admit(tenant.id, proof);
  if (!matches(c.env, tenant, workspace)) return fail(c, 403);
  const staged = await authority.broker({
    put: { stage: "redeem", tenant, proof },
    digest: tenant.cookie,
  });
  if (!staged) return fail(c, 503);
  return c.redirect("https://" + tenant.host + callback, 303);
}

/** The workspace cannot read or clear the auth origin's host-only cookie. */
export function finishGoogleSignOut(c: SignIn): Response {
  const destination = "https://" + c.env.MANAGED_GOOGLE;
  const nonce = randomSecret();
  deleteCookie(c, tenantCookie, options);
  c.header("Referrer-Policy", "strict-origin");
  c.header(
    "Content-Security-Policy",
    `${policy}; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; form-action 'self' ${destination}`,
  );
  const title = "Signing out of Bricole";
  const main = `${renderPageHead({ title, lede: "Your workspace session has ended. Finish signing out so Bricole forgets your Google account in this browser." })}
<form id="finish-sign-out" method="post" action="${escapeHtml(destination)}/auth/sign-out">
${button({ type: "submit", label: "Finish signing out" })}
</form>
<script nonce="${nonce}">document.getElementById("finish-sign-out").submit()</script>`;
  return c.html(renderDocument({ title, main, nonce }));
}

async function forgetIdentity(c: SignIn, authority: Authority) {
  const identity = readCookie(c, identityCookie);
  if (identity)
    await authority.broker({ take: "identity", digest: await credentialDigest(identity) });
  deleteCookie(c, identityCookie, options);
}

async function signOutFromWorkspace(c: SignIn, authority: Authority, domain: string) {
  const origin = c.req.header("Origin");
  const slug = origin && URL.parse(origin)?.hostname.split(".")[0];
  if (!slug || !validSlug(c.env, slug) || origin !== "https://" + slug + "." + domain)
    return c.body(null, 403);
  try {
    const host = await lookupHost(c.env, { slug });
    if (
      !host ||
      !("slug" in host) ||
      host.slug !== slug ||
      !host.google ||
      host.status !== "active"
    )
      return c.body(null, 403);
    await forgetIdentity(c, authority);
    deleteCookie(c, googleCookie, options);
    return c.redirect(origin + "/auth/signed-out", 303);
  } catch {
    return c.html(
      renderNotice({
        title: "Sign-out isn’t complete",
        body: [
          "Bricole may still remember your Google account in this browser. Go back and choose Finish signing out again.",
        ],
      }),
      503,
    );
  }
}

/** Only the shared origin can send a callback to the private Google identity service. */
export async function authOrigin(request: Request, env: Env): Promise<Response> {
  const c = new Context<HostEnv>(request, { env });
  protect(c);
  try {
    const url = new URL(request.url);
    const authority = registry(env);
    const domain = env.MANAGED_DOMAIN;
    if (
      !googleReady(env) ||
      !domain ||
      !env.MANAGED_GOOGLE ||
      !authority ||
      env.MANAGED_HOST_ID !== undefined ||
      !originMatches(c, url, env.MANAGED_GOOGLE)
    )
      return fail(c);
    const ip = request.headers.get("CF-Connecting-IP") ?? "127.0.0.1";
    if (url.pathname === callback && request.method === "GET")
      return await finish(c, authority, url, ip);
    if (url.pathname === "/auth/sign-out" && request.method === "POST")
      return url.search ? c.body(null, 403) : signOutFromWorkspace(c, authority, domain);
    if (url.pathname === "/forget" && c.req.method === "POST") {
      if (url.search || c.req.header("Origin") !== url.origin) return fail(c, 403);
      await forgetIdentity(c, authority);
      return c.redirect(chooserPath, 303);
    }
    if (
      (url.pathname === start && (request.method === "POST" || request.method === "GET")) ||
      ((url.pathname === "/" || url.pathname === chooserPath) && request.method === "GET")
    )
      return url.search ? fail(c) : await begin(c, authority, url, ip);
    return c.body(null, 404);
  } catch {
    // RPC exceptions can contain provider or callback data.
    return fail(c, 503);
  }
}
