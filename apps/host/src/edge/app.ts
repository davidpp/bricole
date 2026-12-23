import { ArtifactId, operation } from "@bricole/protocol";
import { Hono } from "hono";
import { hostLimits } from "../domain/limits";
import {
  appsDomainOf,
  artifactOfHostname,
  generatedOriginOfLabel,
  noAppsDomain,
} from "../domain/origins";
import { resolveHost } from "../hosting/resolve";
import { artifactObject } from "./dispatch";
import type { HostEnv } from "./env";
import { http } from "./http";
import { artifactMcp } from "./mcp/artifact";
import { authoring } from "./mcp/authoring";
import { oauth } from "./oauth";
import { origin } from "./origin";
import { view } from "./origin/view";
import { entry } from "./origin/entry";
import { agentEvents } from "./origin/events";
import { errorResponse } from "./respond";
import { admin } from "./routes/admin";
import { connections } from "./routes/connections";
import { listingGrants } from "./routes/listing-grants";
import { emailRoutes } from "./routes/email";
import { organizationRoutes } from "./routes/organization";
import { oidcRoutes } from "./routes/oidc";
import { signOut } from "./routes/sign-out";
import { session } from "./routes/session";
import { setup } from "./routes/setup";
import { shareLinks } from "./routes/share-link";
import { shell } from "./shell";

/** The host's own origin: the shell pages, sign-in, the operator routes, the OAuth authorization server and both agent surfaces. */
const host = new Hono<HostEnv>();

// Every answer depends on who asked, so nothing may be stored by a browser or shared cache. App
// origins answer their assets `private, no-cache` with an ETag instead.
host.use(async (c, next) => {
  await next();
  if (!keepsCachePolicy(c.req.path, c.res.status)) c.header("Cache-Control", "private, no-store");
});

const previewRoute = new RegExp(
  `^${operation("readPreview").http.path.replace("{artifact}", "[^/]+")}$`,
);

/**
 * Whether an answer keeps the Cache-Control its handler set: only a preview image read
 * successfully, whose URL names its digest, so the caller's browser may keep it. Its
 * refusals, and every other answer, are no-store.
 */
export function keepsCachePolicy(path: string, status: number): boolean {
  return status === 200 && previewRoute.test(path);
}

host.get("/healthz", (c) => c.text("ok"));
// The shell's built files, on this origin only: wrangler.jsonc runs the Worker first, so no
// artifact origin answers them. Copied, so the no-store above can be set on the answer.
host.get("/assets/*", async (c) => {
  const asset = await c.env.ASSETS.fetch(c.req.raw);
  return new Response(asset.body, asset);
});
host.route("/auth/email", emailRoutes);
host.route("/", organizationRoutes);
host.route("/auth/oidc", oidcRoutes);
host.route("/", session);
host.route("/", signOut);
host.route("/", admin);
host.route("/", connections);
host.route("/", listingGrants);
host.route("/", setup);
host.route("/", http);
host.route("/", oauth);
host.route("/", authoring);
host.route("/", artifactMcp);
host.route("/", agentEvents);
host.route("/", entry);
host.route("/", shareLinks);
host.route("/", shell);

host.notFound(() =>
  errorResponse("not-found", "There is no such route. GET /api lists the operations."),
);

/** Which router a request's Host header picks. */
export type Origin =
  | { readonly kind: "host" }
  | { readonly kind: "website"; readonly artifact: ArtifactId }
  | { readonly kind: "unknown" }
  | { readonly kind: "artifact"; readonly artifact: ArtifactId }
  /** Where a share-link visitor opens the artifact's app. */
  | { readonly kind: "visitor"; readonly artifact: ArtifactId }
  /** An artifact's origin asked for while APPS_DOMAIN is absent or empty. */
  | { readonly kind: "unconfigured" };

/** Exact configured hosts select the management router, the private artifact or its public website.
 * An explicitly configured management hostname disables the local catch-all. */
export function originOfHost(
  hostHeader: string | null,
  configured: string | undefined,
  hostDomain?: string,
  aliases?: Readonly<Record<string, unknown>>,
  labelSuffix = "",
): Origin {
  if (hostHeader === null) return { kind: "host" };
  const appsDomain = appsDomainOf(configured);
  const name = hostHeader.toLowerCase();
  if (name === (hostDomain || appsDomain)?.toLowerCase()) return { kind: "host" };
  const alias = aliases !== undefined && Object.hasOwn(aliases, name);
  if (appsDomain === undefined) {
    // A website's own hostname is its alias whatever its first label, `view-` or `site-` included.
    if (
      !alias &&
      (artifactOfHostname(name.replace(/:\d*$/, ""), labelSuffix) ||
        name.startsWith("site-") ||
        name.startsWith("view-"))
    )
      return { kind: "unconfigured" };
  } else {
    const suffix = `.${appsDomain.toLowerCase()}`;
    if (name.endsWith(suffix)) {
      const generated = generatedOriginOfLabel(name.slice(0, -suffix.length), labelSuffix);
      if (generated) return generated;
    }
  }
  if (alias) {
    const id = ArtifactId.safeParse(aliases[name]);
    return id.success ? { kind: "website", artifact: id.data } : { kind: "unknown" };
  }
  return hostDomain ? { kind: "unknown" } : { kind: "host" };
}

/**
 * No answer of the host, of an artifact's private origin or of its visitors' is for a search engine:
 * said once here, where the Worker picks the origin, so it also covers the answers that reach
 * neither router. A public website is its owner's to have indexed, so it is left alone. A WebSocket
 * upgrade passes as it is, since copying it would drop the socket.
 */
async function noindex(answer: Response | Promise<Response>): Promise<Response> {
  const response = await answer;
  if (response.status === 101 || response.webSocket) return response;
  const marked = new Response(response.body, response);
  marked.headers.set("X-Robots-Tag", "noindex, nofollow");
  return marked;
}

/** One Worker for every origin: the Host header decides which app answers. */
export const app = {
  async fetch(request: Request, deployment: Env, ctx: ExecutionContext): Promise<Response> {
    // Every origin and both objects judge by these limits, so an invalid value stops them all
    // rather than letting any part run on numbers the operator did not set.
    const limits = hostLimits(deployment.LIMITS);
    if (!limits.ok) {
      console.error(limits.message);
      return Promise.resolve(
        errorResponse("unavailable", limits.message, {}, { "Cache-Control": "private, no-store" }),
      );
    }
    const env = await resolveHost(request, deployment);
    if (env instanceof Response) return noindex(env);
    const picked = originOfHost(
      new URL(request.url).host,
      env.APPS_DOMAIN,
      env.HOST_DOMAIN,
      env.PUBLIC_WEBSITE_HOSTS,
      env.APPS_LABEL_SUFFIX,
    );
    switch (picked.kind) {
      case "host":
        return noindex(host.fetch(request, env, ctx));
      case "website":
        return artifactObject(env, picked.artifact).serveWebsite(request);
      case "unknown":
        return noindex(
          new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } }),
        );
      case "artifact":
        return noindex(origin.fetch(request, env, ctx));
      case "visitor":
        return noindex(view.fetch(request, env, ctx));
      case "unconfigured":
        console.error("APPS_DOMAIN is not set, so no artifact origin can answer");
        return noindex(
          errorResponse("unavailable", noAppsDomain, {}, { "Cache-Control": "private, no-store" }),
        );
    }
  },
};
