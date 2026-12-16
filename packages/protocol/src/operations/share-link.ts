import { z } from "zod";
import { ArtifactId } from "../ids";
import { define } from "./definition";

// The artifact's share link: anyone holding it can view the artifact, read only and
// anonymous to its app, optionally behind a password. Owner operations, gated as the website's are.

const path = z.object({ artifact: ArtifactId });

export const ShareLink = z.object({
  enabled: z.boolean(),
  /** The whole link, its secret in the fragment, while it is on; null while off. */
  url: z.url().nullable(),
  expiresAt: z.iso.datetime().nullable(),
  /** Whether a visitor needs a password as well as the link. The password is never returned. */
  password: z.boolean(),
  /** Rises each time the link is turned on or reset; 0 before it was ever on. */
  version: z.number().int().nonnegative(),
});
export type ShareLink = z.infer<typeof ShareLink>;

const shareLink = {
  gate: { kind: "artifact", action: "grants.manage" },
  scope: "bricole:share",
  responses: [{ when: "the link", status: 200, body: { kind: "json", schema: ShareLink } }],
} as const;
const errors = [
  "unauthenticated",
  "insufficient_scope",
  "not-found",
  "forbidden",
  "unavailable",
] as const;
const writeErrors = [...errors, "csrf", "invalid-request"] as const;

export const getShareLink = define({
  ...shareLink,
  name: "getShareLink",
  tool: "get_share_link",
  http: { method: "GET", path: "/api/artifacts/{artifact}/link" },
  input: { path },
  errors,
  description:
    "Read the artifact's share link: whether it is on, the link to copy while it is (its secret is after the #), when it expires, and whether it needs a password. Requires an owner.",
});

/**
 * A link's password: one line, 8 to 128 characters. Every form that takes one checks it so.
 * writeOnly in its JSON Schema tells a client it is a secret to send and never echo, so a
 * shell reads it from stdin rather than taking it as a flag that lands in history.
 */
export const LinkPassword = z
  .string()
  .min(8)
  .max(128)
  .regex(/^[^\r\n]*$/, "A password is one line.")
  .meta({ writeOnly: true });

// Marked again on the nullable argument, where JSON Schema wraps the string in anyOf, so the
// flag sits on the argument's own schema.
const linkPassword = LinkPassword.nullable().meta({ writeOnly: true });

export const setShareLink = define({
  ...shareLink,
  name: "setShareLink",
  tool: "set_share_link",
  http: { method: "PUT", path: "/api/artifacts/{artifact}/link" },
  input: {
    path,
    body: z.object({
      enabled: z.boolean(),
      expiresAt: z.iso.datetime().nullable().optional(),
      password: linkPassword.optional(),
      requirePassword: z.boolean().optional(),
    }),
  },
  errors: writeErrors,
  description:
    "Turn the share link on or off. While on, anyone with the link can view the artifact without signing in, read only, and its app sees them as an anonymous viewer. Turning it on again makes a new link; the old one never works again. expiresAt, at most lifetimes.maxLinkSeconds ahead, which GET /api answers under limits, ends the link and every visit through it; null keeps it open, and leaving it out keeps the current expiry of a link that is on; a link turned on anew, after it was off or expired, has none unless you send one. An expired link reads as off. Turning it off ends every visit. password, with enabled true, sets the password in the same change, so the link never opens without it; null removes it, and leaving it out keeps the current one. requirePassword true, with enabled true and no password, refuses the change unless the link already has one, so it never opens without. Requires an owner.",
});

export const resetShareLink = define({
  ...shareLink,
  name: "resetShareLink",
  tool: "reset_share_link",
  http: { method: "POST", path: "/api/artifacts/{artifact}/link/reset" },
  input: { path },
  errors: writeErrors,
  description:
    "Replace the share link with a new one. The old link stops working and everyone who opened it loses access. The link must be on. Requires an owner.",
});

export const setLinkPassword = define({
  ...shareLink,
  name: "setLinkPassword",
  tool: "set_link_password",
  http: { method: "PUT", path: "/api/artifacts/{artifact}/link/password" },
  input: {
    path,
    body: z.object({ password: linkPassword }),
  },
  errors: writeErrors,
  description:
    "Require a password, 8 to 128 characters, as well as the share link, or send null to remove it. Setting, changing or removing it ends every visit, so everyone must open the link again. The password is never returned or recorded. The link must be on. Requires an owner.",
});
