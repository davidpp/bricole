import { deploymentQuota } from "../object/directory/quota";
import { generatedOriginOfLabel } from "../domain/origins";
import { accessConfig } from "../edge/identity/access";
import { emailService } from "../edge/identity/email";
import { partitionOAuth } from "../edge/oauth/partition";
import { authOrigin } from "./broker";
import { googleReady, routedSlug } from "./google";
import { control } from "./control";
import { lookupHost, registry } from "./registry";
import { hostSlug, type HostKey } from "./registry-store";

const refuse = (status: number) =>
  new Response(null, { status, headers: { "Cache-Control": "private, no-store" } });

/** Only one DNS label above either configured zone can name a host. */
function keyFor(name: string, domain: string, apps: string): HostKey | undefined {
  if (name.endsWith("." + domain)) {
    const slug = hostSlug.safeParse(name.slice(0, -domain.length - 1));
    return slug.success ? { slug: slug.data } : undefined;
  }
  if (!name.endsWith("." + apps)) return undefined;
  const label = name.slice(0, -apps.length - 1);
  const id = /-([a-f0-9]{24})$/.exec(label)?.[1];
  return id && generatedOriginOfLabel(label, "-" + id) ? { id } : undefined;
}

/**
 * Static hosts keep their bindings untouched. In managed mode no directory, artifact or
 * credential is consulted until the authority names an active host. The raw environment is
 * shared across requests; only the copy below may carry a host's identity.
 */
export async function resolveHost(request: Request, env: Env): Promise<Env | Response> {
  const domain = env.MANAGED_DOMAIN;
  const apps = env.APPS_DOMAIN;
  if (
    env.MANAGED_HOST_ID !== undefined ||
    env.MANAGED_OWNER_SUBJECT !== undefined ||
    env.MANAGED_GOOGLE_HOST !== undefined
  )
    return refuse(503);
  if (env.MANAGED_MONTHLY_QUOTA !== undefined) {
    if (!domain) return refuse(503);
    try {
      deploymentQuota(env.MANAGED_MONTHLY_QUOTA);
    } catch {
      return refuse(503);
    }
  }
  const google = googleReady(env);
  if ((env.MANAGED_GOOGLE !== undefined || env.GOOGLE_IDENTITY !== undefined) && !google)
    return refuse(503);
  const suffix = env.MANAGED_SLUG_SUFFIX;
  if (suffix !== undefined && (!domain || !/^-[a-z0-9]{1,31}$/.test(suffix))) return refuse(503);
  if (domain === undefined && env.HOST_REGISTRY === undefined) return env;
  if (
    !domain ||
    !apps ||
    !env.HOST_REGISTRY ||
    !env.OAUTH_KV ||
    env.HOST_DOMAIN !== "control." + domain ||
    domain === apps ||
    apps.endsWith("." + domain) ||
    domain.endsWith("." + apps) ||
    env.SIGN_IN_PROVIDER !== "access" ||
    !accessConfig(env) ||
    emailService(env)
  )
    return refuse(503);

  const url = new URL(request.url);
  if (url.protocol !== "https:") return refuse(404);
  if (url.host === env.MANAGED_GOOGLE) {
    try {
      // Never silently repurpose a tenant's origin and its browser storage as the shared login.
      const authority = registry(env);
      if (!authority || (await authority.lookup({ slug: "auth" }))) return refuse(503);
      if (request.method === "GET" && url.pathname === "/healthz")
        return new Response("ok", { headers: { "Cache-Control": "no-store" } });
      if (
        request.method === "GET" &&
        /^\/assets\/(?:fonts\/[a-z0-9-]+\.woff2|crayon\/underline-yellow\.png)$/.test(url.pathname)
      )
        return await env.ASSETS.fetch(new URL(url.pathname, url.origin));
      return await authOrigin(request, env);
    } catch {
      return refuse(503);
    }
  }
  if (url.host === env.HOST_DOMAIN) {
    if (request.method === "GET" && url.pathname === "/healthz" && url.search === "?google") {
      try {
        const authority = registry(env);
        if (!authority) return refuse(503);
        if (await authority.lookup({ slug: "auth" })) return refuse(409);
        // Older Workers answer plain "ok" to every health query, even with a collision.
        return new Response("auth available", { headers: { "Cache-Control": "no-store" } });
      } catch {
        return refuse(503);
      }
    }
    if (request.method === "GET" && url.pathname === "/healthz")
      return new Response("ok", { headers: { "Cache-Control": "no-store" } });
    return control(request, env);
  }

  const key = keyFor(url.host, domain, apps);
  if (!key || ("slug" in key && !routedSlug(env, key.slug))) return refuse(404);
  try {
    const host = await lookupHost(env, key);
    if (!host || host.status !== "active") return refuse(404);
    if ("slug" in key ? host.slug !== key.slug : host.id !== key.id) return refuse(503);
    return {
      ...env,
      ...(host.google && { SIGN_IN_PROVIDER: "oidc" as const, MANAGED_GOOGLE_HOST: true }),
      MANAGED_HOST_ID: host.id,
      MANAGED_OWNER_SUBJECT: host.ownerSubject,
      HOST_DOMAIN: host.slug + "." + domain,
      APPS_LABEL_SUFFIX: "-" + host.id,
      PUBLIC_WEBSITE_HOSTS: {},
      OAUTH_KV: partitionOAuth(env.OAUTH_KV, host.id),
      // These settings apply to an entire installation, never to a personal host.
      CLOUDFLARE_ANALYTICS_TOKEN: "",
      DEV_SIGNIN: "",
      SETUP_CODE: "",
      CREATORS: "",
    };
  } catch {
    return refuse(503);
  }
}
