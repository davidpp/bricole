import type { ArtifactId } from "@bricole/protocol";
import type { Context } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { frameCookie } from "./frame-cookie";
import { organizationHost } from "./organization-policy";
import { secretPattern } from "../../domain/secret";
import type { VisitCaller } from "../../object/rpc";
import { credentialDigest } from "./secret";

// A share-link visit's cookies. On the host origin, one per artifact, named by the
// ID's random part, so one browser can hold visits to several. On the artifact's visitor origin,
// `view-<26>`, one name, as that origin belongs to one artifact's visits. Each value is random and
// the artifact's object keeps only its digest; neither ever reaches app code, which forward.ts
// passes `__Host-app_` cookies only.

const originCookie = "__Host-bricole_visit";

const hostCookie = (artifact: ArtifactId) => `${originCookie}_${artifact.slice("art_".length)}`;

const options = { httpOnly: true, secure: true, sameSite: "Lax", path: "/" } as const;

/**
 * The digest of the request's visit cookie for `artifact` on the host origin, if it carries one.
 * An organization's workspace takes no visit, since its provider admitted no one by it.
 */
export async function hostVisit(
  c: Context<{ Bindings: Env }>,
  artifact: ArtifactId,
): Promise<string | undefined> {
  if (organizationHost(c.env)) return undefined;
  const value = getCookie(c, hostCookie(artifact));
  return value !== undefined && secretPattern.test(value) ? credentialDigest(value) : undefined;
}

export function setHostVisit(c: Context, artifact: ArtifactId, secret: string, expiresAt: string) {
  setCookie(c, hostCookie(artifact), secret, { ...options, expires: new Date(expiresAt) });
}

/** The visit the visitor-origin cookie names, as the artifact's object decides it. */
export async function originVisit(c: Context): Promise<VisitCaller | undefined> {
  const value = getCookie(c, originCookie);
  if (value === undefined) return undefined;
  // A malformed value still names a visit, one that is not live: the object answers it as gone.
  return {
    visit: { cookie: "origin", digest: await credentialDigest(value) },
    credential: { kind: "link" },
  };
}

export function setOriginVisit(c: Context<{ Bindings: Env }>, secret: string, expiresAt: string) {
  setCookie(c, originCookie, secret, { ...frameCookie(c.env), expires: new Date(expiresAt) });
}
