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
import { renderConsentErrorPage } from "../edge/shell/consent";
import { renderDocument } from "../edge/shell/layout";
import { button } from "../edge/shell/ui/button";
import { escapeHtml } from "../edge/shell/ui/html";
import { renderPageHead } from "../edge/shell/ui/page-head";
import { renderWorkspacePicker } from "../edge/shell/workspaces";
import { flowSeconds, type Tenant } from "./broker-store";
import { googleClaims, googleIssuer, googleReady, routedSlug, type Workspace } from "./google";
import { registry } from "./registry";
import { hostSlug } from "./registry-store";

type SignIn = Context<HostEnv>;
type Authority = NonNullable<ReturnType<typeof registry>>;
const start = "/auth/oidc";
const callback = start + "/callback/oidc";
const tenantCookie = "__Host-bricole_tenant";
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
            "Go back to the page you wanted to open and sign in again in the same browser.",
          ];
  return acceptsHtml(c.req.header("Accept"))
    ? c.html(
        renderConsentErrorPage({ title: "Sign-in didn’t go through", body: [message] }),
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

function consumeCookie(c: SignIn, name: string) {
  const values = (c.req.header("Cookie") ?? "")
    .split(";")
    .map((pair) => pair.trim())
    .filter((pair) => pair.startsWith(name + "="));
  deleteCookie(c, name, options);
  const value = values[0]?.slice(name.length + 1);
  return values.length === 1 && value && secretPattern.test(value) ? value : undefined;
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
  // form-action on the broker's 303 to the Google authorization endpoint.
  c.header("Referrer-Policy", "strict-origin");
  c.header(
    "Content-Security-Policy",
    `${policy}; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; form-action ${destination} ${googleIssuer}`,
  );
  const title = "Sign in to Bricole";
  const main = `${renderPageHead({ title })}
<form method="post" action="${escapeHtml(destination + start)}">
<input type="hidden" name="flow" value="${flow}">
${button({ type: "submit", label: "Continue with Google" })}
</form>
<script nonce="${nonce}">document.forms[0].submit()</script>`;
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
  const started = await c.env.GOOGLE_IDENTITY?.startOidc(ip);
  if (started?.status === 429) c.header("Retry-After", "60");
  if (started?.status !== 200 || !started.url || !started.state) return fail(c, 503);
  const target = new URL(started.url);
  const state = authorization(target, url.origin);
  if (!state) return fail(c, 503);
  const secret = randomSecret();
  const saved = await authority.broker({
    put: { stage: "google", state, stateCookie: started.state, tenant },
    digest: await credentialDigest(secret),
  });
  if (!saved) return fail(c, 503);
  setCookie(c, googleCookie, secret, { ...options, maxAge: flowSeconds });
  return c.redirect(target.href, 303);
}

async function finish(c: SignIn, authority: Authority, url: URL, ip: string, domain: string) {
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
  const { tenant } = saved;
  if (!tenant) {
    const workspaces = await authority.discover(proof);
    if (!workspaces.every(({ slug }) => validSlug(c.env, slug))) return fail(c, 503);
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
      return await finish(c, authority, url, ip, domain);
    if (
      (url.pathname === start && (request.method === "POST" || request.method === "GET")) ||
      (url.pathname === "/" && request.method === "GET")
    )
      return url.search ? fail(c) : await begin(c, authority, url, ip);
    return c.body(null, 404);
  } catch {
    // RPC exceptions can contain provider or callback data.
    return fail(c, 503);
  }
}
