import { generatedOriginOfLabel } from "../domain/origins";
import { accessConfig } from "../edge/identity/access";
import { emailService } from "../edge/identity/email";
import { partitionOAuth } from "../edge/oauth/partition";
import { control } from "./control";
import { lookupHost } from "./registry";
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
  if (env.MANAGED_HOST_ID !== undefined || env.MANAGED_OWNER_SUBJECT !== undefined)
    return refuse(503);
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
  if (url.host === env.HOST_DOMAIN) {
    if (request.method === "GET" && url.pathname === "/healthz")
      return new Response("ok", { headers: { "Cache-Control": "no-store" } });
    return control(request, env);
  }

  const key = keyFor(url.host, domain, apps);
  if (!key) return refuse(404);
  try {
    const host = await lookupHost(env, key);
    if (!host || host.status !== "active") return refuse(404);
    if ("slug" in key ? host.slug !== key.slug : host.id !== key.id) return refuse(503);
    return {
      ...env,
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
