import { maxEmailChars } from "@bricole/protocol/constants";
import { z } from "zod";
import type { EmailService } from "../edge/identity/email";

declare global {
  interface Env {
    readonly MANAGED_GOOGLE?: string;
    readonly GOOGLE_IDENTITY?: EmailService;
    readonly MANAGED_GOOGLE_HOST?: boolean;
    readonly MANAGED_SLUG_SUFFIX?: string;
  }
}

export const googleIssuer = "https://accounts.google.com";

/** Only the private identity service can supply these claims from a verified ID token. */
export type GoogleProof = {
  readonly issuer: string;
  readonly subject: string;
  readonly email: string;
  readonly emailVerified: true;
  readonly hostedDomain?: string;
};

export const googleClaims = z
  .object({
    issuer: z.literal(googleIssuer),
    subject: z.string().regex(/^[!-~]{1,255}$/),
    email: z.email().max(maxEmailChars),
    emailVerified: z.literal(true),
    hostedDomain: z.string().min(1).max(253).optional(),
  })
  .transform(({ issuer, subject, email, emailVerified, hostedDomain }): GoogleProof => ({
    issuer,
    subject,
    email,
    emailVerified,
    ...(hostedDomain && { hostedDomain }),
  }));

export type Workspace = {
  readonly id: string;
  readonly slug: string;
  readonly owner: boolean;
  readonly creator: boolean;
};

export function googleReady(env: Env): boolean {
  return (
    !!env.MANAGED_DOMAIN &&
    env.MANAGED_GOOGLE === "auth." + env.MANAGED_DOMAIN &&
    !!env.GOOGLE_IDENTITY
  );
}

/** These prefixes name executable origins, never workspaces, on a shared zone. */
export function reservedOrigin(env: Env, slug: string): boolean {
  return (
    !!env.MANAGED_DOMAIN &&
    env.MANAGED_DOMAIN === (env.MANAGED_APPS_DOMAIN ?? env.APPS_DOMAIN) &&
    /^(art|site|view)-/.test(slug)
  );
}

/** Some deployments route only a subset of the zone to this Worker. */
export function routedSlug(env: Env, slug: string): boolean {
  const suffix = env.MANAGED_SLUG_SUFFIX;
  return (
    !reservedOrigin(env, slug) &&
    (suffix === undefined || (slug.length > suffix.length && slug.endsWith(suffix)))
  );
}
