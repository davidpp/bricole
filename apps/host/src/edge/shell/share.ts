import { day as dayMs, minute, second } from "@bricole/protocol/constants";
import css from "./share.css" with { type: "text" };
import { LinkPassword, WorkspaceRole, type ArtifactId, type ShareLink } from "@bricole/protocol";
import { formatDuration } from "@bricole/protocol/limits";
import type { ShareLinkMode } from "../../domain/share-link";
import { copyable } from "./page-parts";
import { button } from "./ui/button";
import { input, radioList } from "./ui/field";
import { escapeHtml } from "./ui/html";

// General access on the Share card: who can open the artifact besides the people
// listed, the link to send while anyone with it can, and its password and expiry. The forms post
// to share-settings.ts.

export { css as shareCss };

/** What the card's General access section shows: the controls to its owner, a line to others. */
export type ShareLinkCard =
  | {
      readonly manage: true;
      readonly artifact: ArtifactId;
      readonly link: ShareLink;
      readonly csrf: string;
      /** How far ahead the link may expire, lifetimes.maxLinkSeconds: the date field's range. */
      readonly maxLinkMs: number;
    }
  | { readonly manage: false; readonly access: ShareLinkMode };

export function accessOf(link: Pick<ShareLink, "enabled" | "password">): ShareLinkMode {
  return link.enabled ? (link.password ? "password" : "link") : "private";
}

const choices = [
  {
    value: "private",
    label: "Only people with access",
    hint: "They sign in and open the artifact link above.",
  },
  {
    value: "link",
    label: "Anyone with the link",
    hint: "No sign-in needed. They can view, not change.",
  },
  {
    value: "password",
    label: "Password protected",
    hint: "Anyone with the link and the password can view.",
  },
] as const;

/** What the card says of everyone signed in to the workspace: the choice to an owner, a line to others. */
export type WorkspaceAccessCard =
  | {
      readonly manage: true;
      readonly artifact: ArtifactId;
      readonly role: WorkspaceRole | null;
      readonly csrf: string;
    }
  | { readonly manage: false; readonly role: WorkspaceRole | null };

const workspaceChoices = [
  { value: "none", label: "No access", hint: "Being signed in here isn’t enough to open it." },
  { value: "viewer", label: "View", hint: "Anyone signed in here can open the artifact link." },
  {
    value: "contributor",
    label: "View, comment and write app data",
    hint: "They can also comment and change what the app lets them.",
  },
] as const;

/**
 * The workspace's section of the Share card, apart from the share link's because either can be on
 * without the other. A member who may not change it sees one line while it is on.
 */
export function workspaceAccess(card: WorkspaceAccessCard): string {
  const title = "Everyone in this workspace";
  if (!card.manage) {
    if (card.role === null) return "";
    const line =
      card.role === "contributor" ? "Can view, comment and write app data." : "Can view.";
    return `<div class="card-body"><h3 class="card-section">${title}</h3><p class="share-line">${line}</p></div>`;
  }
  return `<div class="card-body">
<form class="share-form" action="/a/${escapeHtml(card.artifact)}/workspace-access" method="post">
<input type="hidden" name="csrf" value="${escapeHtml(card.csrf)}">
<fieldset class="share-choices"><legend class="card-section">${title}</legend>
${radioList(workspaceChoices, { name: "role", checked: card.role ?? "none", id: "workspace-access" })}
</fieldset>
<div class="share-actions">${button({ small: true, label: "Save workspace access" })}</div>
</form></div>`;
}

/** The role the workspace form asks for, null for none, or undefined for anything else. */
export function readWorkspaceForm(fields: {
  get(name: string): unknown;
}): WorkspaceRole | null | undefined {
  const role = fields.get("role");
  return role === "none" ? null : WorkspaceRole.safeParse(role).data;
}

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/**
 * The General access section of the Share card. A member who may not change it sees one line
 * when the artifact opens to anyone with its link, and nothing when it does not.
 */
export function generalAccess(card: ShareLinkCard, now = Date.now()): string {
  if (!card.manage) {
    if (card.access === "private") return "";
    const line =
      card.access === "password"
        ? "Anyone with the link and the password can view."
        : "Anyone with the link can view.";
    return `<div class="card-body"><h3 class="card-section">General access</h3><p class="share-line">${line}</p></div>`;
  }
  const { artifact, link, csrf, maxLinkMs } = card;
  const access = accessOf(link);
  const action = `/a/${escapeHtml(artifact)}/link`;
  const hidden = `<input type="hidden" name="csrf" value="${escapeHtml(csrf)}">`;
  const passwordHint = link.password
    ? "A password is set. Type a new one to change it; everyone who opened the link will need the new one."
    : "At least 8 characters. Send it separately from the link.";
  const expires = link.expiresAt;
  const sent =
    link.url === null
      ? ""
      : `<div class="share-link">
<p class="field-label" id="share-url-label">Link to send</p>
${copyable("share-url", link.url, "the link", "share-url-label")}
<form class="share-reset" action="${action}" method="post">${hidden}<input type="hidden" name="intent" value="reset">${button({ tone: "quiet", small: true, label: "Reset link" })}<span class="share-hint">Makes a new link. This one stops working for everyone.</span></form>
</div>`;
  return `<div class="card-body general-access">
<form class="share-form" action="${action}" method="post" data-share-form${link.password ? " data-has-password" : ""}>
${hidden}<input type="hidden" name="intent" value="save"><input type="hidden" name="zone" value="0" data-zone>
<fieldset class="share-choices"><legend class="card-section">General access</legend>
${radioList(choices, { name: "access", checked: access, id: "share-access" })}
</fieldset>
<div class="share-password">
<label class="field-label" for="share-password">Password</label>
<div class="share-row">${input({ attrs: ` id="share-password" name="password" type="password" autocomplete="new-password" spellcheck="false" minlength="${LinkPassword.minLength}" maxlength="${LinkPassword.maxLength}" aria-describedby="share-password-hint"` })}${button({ tone: "secondary", type: "button", label: "Generate", attrs: ` data-generate="share-password" hidden` })}</div>
<p class="share-hint" id="share-password-hint">${passwordHint}</p>
<p class="share-said" role="status" data-share-status></p>
</div>
<div class="share-expiry">
<label class="share-check"><input type="checkbox" name="expires" value="on"${expires === null ? "" : " checked"}>Link expires</label>
${input({ attrs: ` name="date" type="date" aria-label="Expiry date" min="${day(now)}" max="${day(now + maxLinkMs - dayMs)}" data-max-ahead="${maxLinkMs}"${expires === null ? "" : ` value="${day(Date.parse(expires))}" data-expires="${escapeHtml(expires)}"`}` })}
${expires === null ? "" : `<input type="hidden" name="kept" value="${escapeHtml(expires)}"><input type="hidden" name="kept-day" value="${day(Date.parse(expires))}" data-kept-day>`}
</div>
<div class="share-actions">${button({ small: true, label: "Save" })}</div>
</form>
${sent}</div>`;
}

/** The latest moment of `date` (YYYY-MM-DD) where the browser is, `zone` minutes behind UTC. */
export function endOfDay(date: string, zone: number): number | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (match === null) return undefined;
  const [, year, month, dayOf] = match.map(Number) as [number, number, number, number];
  const ends = Date.UTC(year, month - 1, dayOf, 23, 59, 59, 999);
  return Number.isNaN(ends) ? undefined : ends + zone * minute;
}

/** What the form asks for, or the sentence that says what to fix. */
export type ShareForm =
  | { readonly intent: "reset" }
  | {
      readonly intent: "save";
      readonly access: ShareLinkMode;
      /** Absent to keep the password the link has. */
      readonly password?: string;
      readonly expiresAt: string | null;
    };

export function readShareForm(
  fields: { get(name: string): unknown },
  maxLinkMs: number,
  now = Date.now(),
): { ok: true; value: ShareForm } | { ok: false; message: string } {
  if (fields.get("intent") === "reset") return { ok: true, value: { intent: "reset" } };
  const access = fields.get("access");
  if (access !== "private" && access !== "link" && access !== "password")
    return { ok: false, message: "Choose who can open it." };
  let expiresAt: string | null = null;
  if (access !== "private" && fields.get("expires") === "on") {
    const date = fields.get("date");
    const kept = keptExpiry(fields, date, now);
    if (kept !== undefined) return withExpiry(fields, access, kept);
    const zone = Number(fields.get("zone") ?? 0);
    const ends =
      typeof date === "string" && Number.isInteger(zone) && Math.abs(zone) <= 14 * 60
        ? endOfDay(date, zone)
        : undefined;
    if (ends === undefined || ends <= now || ends > now + maxLinkMs)
      return {
        ok: false,
        message: `Choose an expiry date from today to ${formatDuration(maxLinkMs / second)} from now.`,
      };
    expiresAt = new Date(ends).toISOString();
  }
  return withExpiry(fields, access, expiresAt);
}

/**
 * The stored expiry, to the instant, when the form shows the day it was shown with: saving the
 * card without touching the date must not move the link's end, least of all later. It stands even
 * past a lowered lifetimes.maxLinkSeconds, as the operation keeps it.
 */
function keptExpiry(
  fields: { get(name: string): unknown },
  date: unknown,
  now: number,
): string | undefined {
  const kept = fields.get("kept");
  if (typeof kept !== "string" || date !== fields.get("kept-day")) return undefined;
  const at = Date.parse(kept);
  return Number.isNaN(at) || at <= now ? undefined : new Date(at).toISOString();
}

function withExpiry(
  fields: { get(name: string): unknown },
  access: ShareLinkMode,
  expiresAt: string | null,
): { ok: true; value: ShareForm } | { ok: false; message: string } {
  const password = fields.get("password");
  if (access === "password" && typeof password === "string" && password !== "") {
    if (!LinkPassword.safeParse(password).success)
      return { ok: false, message: "Use a password of 8 to 128 characters, on one line." };
    return { ok: true, value: { intent: "save", access, password, expiresAt } };
  }
  return { ok: true, value: { intent: "save", access, expiresAt } };
}
