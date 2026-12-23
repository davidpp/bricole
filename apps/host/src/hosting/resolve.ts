import { ArtifactId } from "@bricole/protocol";
import { deploymentQuota, deploymentRunsPerMinute } from "../object/directory/quota";
import { aliasConflict, zoneConflict } from "../domain/managed-zones";
import { generatedOriginOfLabel } from "../domain/origins";
import { publicWebsites } from "../domain/public-websites";
import { accessConfig } from "../edge/identity/access";
import { emailService } from "../edge/identity/email";
import { originalOAuth, partitionOAuth } from "../edge/oauth/partition";
import { authOrigin } from "./broker";
import { googleReady, reservedOrigin, routedSlug } from "./google";
import { control } from "./control";
import { organizationReady } from "./organization";
import { originalId } from "./promotion";
import { lookupHost, registry } from "./registry";
import { hostSlug, type HostKey } from "./registry-store";

const refuse = (status: number) =>
  new Response(null, { status, headers: { "Cache-Control": "private, no-store" } });

/** Only one DNS label above either configured zone can name a host. */
function keyFor(
  name: string,
  domain: string,
  apps: string,
  env: Env,
): (HostKey & { origin?: true }) | undefined {
  if (name.endsWith("." + domain)) {
    const slug = hostSlug.safeParse(name.slice(0, -domain.length - 1));
    if (slug.success && !reservedOrigin(env, slug.data)) return { slug: slug.data };
  }
  if (!name.endsWith("." + apps)) return undefined;
  const label = name.slice(0, -apps.length - 1);
  const id = /-([a-f0-9]{24})$/.exec(label)?.[1];
  if (id && id !== originalId && generatedOriginOfLabel(label, "-" + id)) return { id };
  const slug = /^(?:art|site|view)-[a-z2-7]{26}-([a-z0-9-]{1,23})$/.exec(label)?.[1];
  return slug && hostSlug.safeParse(slug).success && generatedOriginOfLabel(label, "-" + slug)
    ? { slug, origin: true }
    : undefined;
}

function hostname(name: string): boolean {
  return (
    typeof name === "string" &&
    name.length <= 253 &&
    name.includes(".") &&
    name.split(".").every((part) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part)) &&
    URL.parse("https://" + name)?.hostname === name
  );
}

function validOriginal(env: Env, domain: string, apps: string): boolean {
  const { HOST_DOMAIN: host, APPS_DOMAIN: zone, APPS_LABEL_SUFFIX: suffix } = env;
  const longestPrefix = "site-".length + 26 + ".".length;
  if (
    !hostname(host) ||
    !hostname(zone) ||
    !hostname(domain) ||
    !hostname(apps) ||
    domain.length + "control.".length > 253 ||
    apps.length + longestPrefix + 1 + originalId.length > 253 ||
    host !== host.split(".")[0] + "." + zone ||
    /^(art|view|site)-/.test(host) ||
    typeof suffix !== "string" ||
    !/^(?:-[a-z0-9]{1,31})?$/.test(suffix) ||
    zone.length + longestPrefix + suffix.length > 253 ||
    typeof env.MANAGED_ACCESS_AUD !== "string" ||
    typeof env.MANAGED_ACCESS_TEAM_DOMAIN !== "string"
  )
    return false;
  for (const [name, id] of Object.entries(env.PUBLIC_WEBSITE_HOSTS ?? {})) {
    if (
      !hostname(name) ||
      !ArtifactId.safeParse(id).success ||
      name === host ||
      aliasConflict(name, domain, apps, zone, env.MANAGED_SLUG_SUFFIX) ||
      (name === name.split(".")[0] + "." + zone && /^(art|view|site)-/.test(name))
    )
      return false;
  }
  const service = emailService(env);
  if (service && env.GOOGLE_IDENTITY) return false;
  if (env.SIGN_IN_PROVIDER === "access")
    return (
      typeof env.ACCESS_AUD === "string" &&
      typeof env.ACCESS_TEAM_DOMAIN === "string" &&
      !!accessConfig(env) &&
      env.ACCESS_AUD !== env.MANAGED_ACCESS_AUD
    );
  return !!service && (env.SIGN_IN_PROVIDER === "email" || env.SIGN_IN_PROVIDER === "oidc");
}

function originalOrigin(name: string, env: Env): boolean {
  if (name === env.HOST_DOMAIN || Object.hasOwn(env.PUBLIC_WEBSITE_HOSTS ?? {}, name)) return true;
  const zone = "." + env.APPS_DOMAIN;
  return (
    name.endsWith(zone) &&
    !!generatedOriginOfLabel(name.slice(0, -zone.length), env.APPS_LABEL_SUFFIX)
  );
}

/** The control, broker and tenant routers must never see the original identity service or Access settings. */
function managedBindings(env: Env, domain: string, apps: string): Env {
  const managed = {
    ...env,
    HOST_DOMAIN: "control." + domain,
    APPS_DOMAIN: apps,
    APPS_LABEL_SUFFIX: "",
    PUBLIC_WEBSITE_HOSTS: {},
    SIGN_IN_PROVIDER: "access",
    ACCESS_TEAM_DOMAIN: env.MANAGED_ACCESS_TEAM_DOMAIN ?? "",
    ACCESS_AUD: env.MANAGED_ACCESS_AUD ?? "",
    ACCESS_EMAIL_VERIFIED: "",
    IDENTITY: undefined,
  };
  return managed;
}

/**
 * Static hosts keep their bindings untouched. In managed mode no directory, artifact or
 * credential is consulted until the authority names an active host. The raw environment is
 * shared across requests; only the copy below may carry a host's identity.
 */
export async function resolveHost(request: Request, env: Env): Promise<Env | Response> {
  const domain = env.MANAGED_DOMAIN;
  const promoted = env.MANAGED_APPS_DOMAIN !== undefined;
  const apps = promoted ? env.MANAGED_APPS_DOMAIN : env.APPS_DOMAIN;
  if (
    (env.MANAGED_TRUSTED_APPS !== undefined && (!domain || env.MANAGED_TRUSTED_APPS !== "true")) ||
    (!promoted &&
      (env.MANAGED_ACCESS_TEAM_DOMAIN !== undefined || env.MANAGED_ACCESS_AUD !== undefined)) ||
    env.MANAGED_HOST_ID !== undefined ||
    env.MANAGED_OWNER_SUBJECT !== undefined ||
    env.MANAGED_ORGANIZATION_ID !== undefined ||
    env.MANAGED_GOOGLE_HOST !== undefined
  )
    return refuse(503);
  if (
    env.MANAGED_PUBLIC_WEBSITES !== undefined &&
    (!domain || publicWebsites(env.MANAGED_PUBLIC_WEBSITES) === undefined)
  )
    return refuse(503);
  if (env.MANAGED_MONTHLY_QUOTA !== undefined || env.MANAGED_APP_RUNS_PER_MINUTE !== undefined) {
    if (!domain) return refuse(503);
    try {
      deploymentQuota(env.MANAGED_MONTHLY_QUOTA);
      deploymentRunsPerMinute(env.MANAGED_APP_RUNS_PER_MINUTE);
    } catch {
      return refuse(503);
    }
  }
  if (
    (env.MANAGED_ORGANIZATION_ISSUER !== undefined || env.ORGANIZATION_IDENTITY !== undefined) &&
    !organizationReady(env)
  )
    return refuse(503);
  const google = googleReady(env);
  if ((env.MANAGED_GOOGLE !== undefined || env.GOOGLE_IDENTITY !== undefined) && !google)
    return refuse(503);
  const suffix = env.MANAGED_SLUG_SUFFIX;
  if (suffix !== undefined && (!domain || !/^-[a-z0-9]{1,31}$/.test(suffix))) return refuse(503);
  if (!promoted && domain === undefined && env.HOST_REGISTRY === undefined) return env;
  if (
    typeof domain !== "string" ||
    !domain ||
    typeof apps !== "string" ||
    !apps ||
    !env.HOST_REGISTRY ||
    !env.OAUTH_KV ||
    !hostname(domain) ||
    !hostname(apps)
  )
    return refuse(503);
  const original = promoted ? env : undefined;
  if (original && !validOriginal(original, domain, apps)) return refuse(503);
  if (
    zoneConflict(
      domain,
      apps,
      env.MANAGED_TRUSTED_APPS === "true",
      suffix,
      original && {
        apps: original.APPS_DOMAIN,
        host: original.HOST_DOMAIN,
        labelSuffix: original.APPS_LABEL_SUFFIX,
      },
    )
  )
    return refuse(503);
  if (original) env = managedBindings(original, domain, apps);
  if (
    env.HOST_DOMAIN !== "control." + domain ||
    env.SIGN_IN_PROVIDER !== "access" ||
    !accessConfig(env) ||
    emailService(env)
  )
    return refuse(503);

  const url = new URL(request.url);
  if (url.protocol !== "https:" || url.username || url.password) return refuse(404);
  if (original && originalOrigin(url.host, original)) {
    try {
      const host = await lookupHost(original, { id: originalId });
      if (host?.id !== originalId || host.status !== "active") return refuse(404);
      return {
        ...original,
        MANAGED_HOST_ID: originalId,
        OAUTH_KV: originalOAuth(original.OAUTH_KV),
        SETUP_CODE: "",
        DEV_SIGNIN: "",
        CLOUDFLARE_ANALYTICS_TOKEN: "",
      };
    } catch {
      return refuse(503);
    }
  }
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

  const key = keyFor(url.host, domain, apps, env);
  if (!key || ("slug" in key && !routedSlug(env, key.slug))) return refuse(404);
  try {
    const host = await lookupHost(env, "slug" in key ? { slug: key.slug } : key);
    if (!host || host.status !== "active") return refuse(404);
    if (!("slug" in host)) return refuse(503);
    if ("slug" in key ? host.slug !== key.slug : host.id !== key.id) return refuse(503);
    // A second address for the same artifact would split browser storage and credentials.
    if (("id" in key && host.originLabel) || (key.origin && !host.originLabel)) return refuse(404);
    return {
      ...env,
      ...(host.google && { SIGN_IN_PROVIDER: "oidc" as const, MANAGED_GOOGLE_HOST: true }),
      MANAGED_HOST_ID: host.id,
      ...(host.organizationId
        ? { SIGN_IN_PROVIDER: "oidc" as const, MANAGED_ORGANIZATION_ID: host.organizationId }
        : {}),
      ...(host.ownerSubject !== undefined && { MANAGED_OWNER_SUBJECT: host.ownerSubject }),
      HOST_DOMAIN: host.slug + "." + domain,
      APPS_LABEL_SUFFIX: "-" + (host.originLabel ? host.slug : host.id),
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
