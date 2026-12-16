import { maxEmailChars } from "@bricole/protocol/constants";
import css from "./invitations.css" with { type: "text" };
import { escapeHtml } from "./ui/html";
import { callout, calloutCss } from "./ui/callout";
import { panel, panelBody, panelCss, panelFoot, panelHint } from "./ui/panel";
import { input, select } from "./ui/field";
import { renderPageHead } from "./ui/page-head";
import { button, linkButton } from "./ui/button";
import { parseArtifactId } from "@bricole/protocol";
import { Hono, type Context } from "hono";
import { z } from "zod";
import { formatDuration } from "@bricole/protocol/limits";
import { limitsOf } from "../../domain/limits";
import { hostOrigin } from "../../domain/origins";
import { inviteRole, type PendingInvitation } from "../../object/operations/invitations";
import { artifactObject } from "../dispatch";
import type { HostEnv } from "../env";
import { csrfRefusal, csrfToken } from "../identity/csrf";
import { sendHostEmail, verifiedSessionEmail } from "../identity/email";
import { canSendEmail } from "../identity/provider";
import { sessionActor } from "../identity/session";
import { formFields, readBounded } from "../oauth/bounded-body";
import { shellHeaders } from "./artifact";
import { isAdmin, renderDocument } from "./layout";
import { renderNotFoundPage, renderNotice } from "./notices";
import { partsCss } from "./page-parts";

export const invitations = new Hono<HostEnv>();
const manage = "/a/:artifactId/invitations";
const accept = "/a/:artifactId/invitation";
const roleLabel = { viewer: "View", contributor: "View, comment and write app data" } as const;
const flashes = {
  sent: "Invitation sent.",
  recent: "This invitation was just requested. Wait a minute before sending it again.",
  cancelled: "Invitation cancelled.",
  gone: "This invitation is no longer pending. Check who has access in the artifact’s Share panel.",
  failed:
    "Email delivery could not be confirmed. You can resend the pending invitation in a minute.",
  role: "Cancel the pending invitation before changing its permissions.",
} as const;

function formToken(token: string) {
  return `<input type="hidden" name="csrf" value="${escapeHtml(token)}">`;
}

/** How long a new invitation lasts, lifetimes.invitationSeconds, as the page and the mail say it. */
const invitationLifetime = (env: Env) => formatDuration(limitsOf(env).lifetimes.invitationSeconds);

type InviteDraft = { email: string; role: string; invalid: "email" | "role" };

const draftError = (draft: InviteDraft) =>
  draft.invalid === "email" ? "Enter a valid email address." : "Choose an access level.";

/** `lifetime` is how long a new invitation lasts, lifetimes.invitationSeconds, as said: "7 days". */
export function managementPage(
  path: string,
  csrf: string,
  lifetime: string,
  items: readonly PendingInvitation[],
  message?: string,
  draft?: InviteDraft,
) {
  const rows = items
    .map((item) => {
      const email = escapeHtml(item.email);
      const expires = new Date(item.expires).toISOString().slice(0, 10);
      return `<li><div><strong>${email}</strong>${panelHint(`${roleLabel[item.role]} · Expires <time datetime="${expires}">${expires}</time> UTC`)}</div>
<form method="post" class="invite-actions">${csrf}<input type="hidden" name="id" value="${escapeHtml(item.id)}"><input type="hidden" name="email" value="${email}"><input type="hidden" name="role" value="${item.role}">
${button({ tone: "secondary", name: "action", value: "resend", label: "Resend", attrs: ` aria-label="Resend invitation to ${email}"` })}${button({ tone: "quiet", name: "action", value: "cancel", label: "Cancel", attrs: ` aria-label="Cancel invitation to ${email}"` })}</form></li>`;
    })
    .join("");
  const error = draft
    ? `<p class="invite-error" role="alert" id="invite-error">${draftError(draft)}</p>`
    : "";
  const invalid = (field: "email" | "role") =>
    draft?.invalid === field ? ' aria-invalid="true" aria-describedby="invite-error"' : "";
  return `${renderPageHead({ title: "Invite by email", lede: "Choose what this person can do in this artifact.", actions: linkButton({ tone: "secondary", href: path, label: "Back to artifact" }) })}
${message ? `${callout(escapeHtml(message), { tag: "p", attrs: ` role="status"` })}` : ""}
${panel(
  `${csrf}${panelBody(
    `
<label for="recipient">Email address</label>${input({ attrs: ` id="recipient" name="email" value="${escapeHtml(draft?.email ?? "")}" type="email" required maxlength="${maxEmailChars}" autocomplete="off" spellcheck="false"${invalid("email")}` })}
${draft?.invalid === "email" ? error : ""}
<label for="access">Artifact access</label>${select(`<option value="viewer">View</option><option value="contributor"${draft?.role === "contributor" ? " selected" : ""}>View, comment and write app data</option>`, { attrs: ` id="access" name="role"${invalid("role")}` })}
${draft?.invalid === "role" ? error : ""}
${panelHint(`They’ll have ${lifetime} to accept using this email address.`)}`,
    { hook: "invitation-fields" },
  )}
${panelFoot(button({ name: "action", value: "send", label: "Send invitation" }))}`,
  { tag: "form", attrs: ` method="post"` },
)}
${rows ? `<section class="pending"><h2>Pending invitations</h2><ul class="invite-list">${rows}</ul></section>` : ""}`;
}

function missing(c: Context<HostEnv>) {
  return c.html(renderNotFoundPage({}), 404, shellHeaders);
}

function unavailable(c: Context<HostEnv>, actorLabel: string, path: string, admin: boolean) {
  return c.html(
    renderNotice({
      title: "Invitation unavailable",
      actorLabel,
      admin,
      body: [
        "Open this link with the email address that received it. If the invitation expired or was cancelled, ask the owner to send another.",
      ],
      action: {
        // The host's own provider: /auth/email exists only on an email host.
        href: `/auth/sign-in?next=${encodeURIComponent(path)}`,
        label: "Use a different email",
      },
      secondary: { href: "/", label: "View your artifacts" },
    }),
    404,
    shellHeaders,
  );
}

async function admit(c: Context<HostEnv>) {
  const id = parseArtifactId(c.req.param("artifactId") ?? "");
  if (!id.ok || !(c.env.HOST_DOMAIN || c.env.APPS_DOMAIN) || !(await canSendEmail(c.env)))
    return missing(c);
  if (c.req.header("Authorization") !== undefined)
    return c.text("Open this page in your signed-in browser.", 403, shellHeaders);
  const signed = await sessionActor(c);
  if (!signed) return c.redirect(`/auth/sign-in?next=${encodeURIComponent(c.req.path)}`, 303);
  return { object: artifactObject(c.env, id.value), signed, live: `/a/${id.value}` };
}

async function submittedForm(c: Context<HostEnv>) {
  const body = await readBounded(c.req.raw, 2048);
  const form = body.ok ? await formFields(c.req.raw, body.value) : undefined;
  const token = form?.get("csrf");
  if (!form || typeof token !== "string" || (await csrfRefusal(c, token)))
    return c.text("Reload the invitation page and try again.", 403, shellHeaders);
  return form;
}

invitations.get(manage, async (c) => {
  const page = await admit(c);
  if (page instanceof Response) return page;
  const { object, signed, live } = page;
  const items = await object.pendingInvitations(signed.actor.id);
  if (!items) return missing(c);
  const status = c.req.query("status");
  const message = Object.entries(flashes).find(([key]) => key === status)?.[1];
  const main = managementPage(
    live,
    formToken((await csrfToken(c)) ?? ""),
    invitationLifetime(c.env),
    items,
    message,
  );
  return c.html(
    invitationDocument(
      message === undefined ? "Invite by email" : `${message} Invite by email`,
      signed.actor.label,
      main,
      isAdmin(signed.actor),
    ),
    200,
    shellHeaders,
  );
});

invitations.post(manage, async (c) => {
  const page = await admit(c);
  if (page instanceof Response) return page;
  const { object, signed, live } = page;
  const form = await submittedForm(c);
  if (form instanceof Response) return form;
  const flash = (status: keyof typeof flashes) =>
    c.redirect(`${live}/invitations?status=${status}`, 303);
  if (form.get("action") === "cancel") {
    const offer = z.uuid().safeParse(form.get("id"));
    if (!offer.success) return missing(c);
    const outcome = await object.cancelInvitation(signed.actor.id, offer.data);
    return outcome === "missing" ? missing(c) : flash(outcome);
  }
  const email = z
    .string()
    .trim()
    .toLowerCase()
    .max(maxEmailChars)
    .pipe(z.email())
    .safeParse(form.get("email"));
  const role = inviteRole.safeParse(form.get("role"));
  const action = form.get("action");
  if (action !== "send" && action !== "resend") return missing(c);
  if (!email.success || !role.success) {
    const items = await object.pendingInvitations(signed.actor.id);
    if (!items) return missing(c);
    const draft: InviteDraft = {
      email: String(form.get("email") ?? ""),
      role: String(form.get("role") ?? ""),
      invalid: email.success ? "role" : "email",
    };
    const main = managementPage(
      live,
      formToken((await csrfToken(c)) ?? ""),
      invitationLifetime(c.env),
      items,
      undefined,
      draft,
    );
    return c.html(
      invitationDocument(
        `${draftError(draft)} Invite by email`,
        signed.actor.label,
        main,
        isAdmin(signed.actor),
      ),
      400,
      shellHeaders,
    );
  }
  const pendingId = action === "resend" ? z.uuid().safeParse(form.get("id")) : undefined;
  if (pendingId && !pendingId.success) return missing(c);
  const result = await object.offerInvitation(
    signed.actor.id,
    email.data,
    role.data,
    pendingId?.data,
  );
  if (result === "gone") return flash("gone");
  if (result === "missing") return missing(c);
  if (result === "different-role") return flash("role");
  if (result === "recent") return flash("recent");
  const url = new URL(
    `${live}/invitation`,
    hostOrigin("https:", c.env.APPS_DOMAIN, c.env.HOST_DOMAIN),
  );
  try {
    await sendHostEmail(
      c.env,
      email.data,
      "You’re invited to a Bricole artifact",
      `You’ve been invited to a Bricole artifact. Your permissions: ${roleLabel[role.data]}. Sign in with this email address to accept: ${url.href}\n\nThe invitation expires ${invitationLifetime(c.env)} after it was created.`,
    );
  } catch {
    return flash("failed");
  }
  return flash("sent");
});

invitations.get(accept, async (c) => {
  const page = await admit(c);
  if (page instanceof Response) return page;
  const { object, signed } = page;
  const email = await verifiedSessionEmail(c.env, signed);
  const offer = email ? await object.recipientInvitation(email.trim().toLowerCase()) : undefined;
  if (!offer) return unavailable(c, signed.actor.label, c.req.path, isAdmin(signed.actor));
  const main = acceptancePage(offer, formToken((await csrfToken(c)) ?? ""));

  return c.html(
    invitationDocument("Artifact invitation", signed.actor.label, main, isAdmin(signed.actor)),
    200,
    shellHeaders,
  );
});

invitations.post(accept, async (c) => {
  const page = await admit(c);
  if (page instanceof Response) return page;
  const { object, signed, live } = page;
  const form = await submittedForm(c);
  if (form instanceof Response) return form;
  const email = await verifiedSessionEmail(c.env, signed);
  const offer = z.uuid().safeParse(form.get("id"));
  if (!email || !offer.success) return missing(c);
  const accepted = await object.claimInvitation(
    signed.actor.id,
    email.trim().toLowerCase(),
    offer.data,
  );
  return accepted
    ? c.redirect(live, 303)
    : unavailable(c, signed.actor.label, c.req.path, isAdmin(signed.actor));
});

/** A page of this module in its document, with the CSS every invitation page shares. */
export function invitationDocument(
  title: string,
  actorLabel: string,
  main: string,
  admin = false,
): string {
  return renderDocument({
    title,
    actorLabel,
    admin,
    components: [panelCss, calloutCss],
    css: [partsCss, css],
    main,
  });
}

/** What the invited person sees: the artifact, their email and the role, and Accept. */
export function acceptancePage(
  offer: {
    readonly id: string;
    readonly title: string;
    readonly email: string;
    readonly role: keyof typeof roleLabel;
  },
  csrf: string,
): string {
  return `${renderPageHead({ title: offer.title, lede: "You’ve been invited to this artifact." })}${panel(`${csrf}<input type="hidden" name="id" value="${escapeHtml(offer.id)}">${panelBody(`<dl class="invite-details"><dt>Invited email</dt><dd>${escapeHtml(offer.email)}</dd><dt>Artifact access</dt><dd>${roleLabel[offer.role]}</dd></dl>`)}${panelFoot(`<a href="/">Back to library</a>${button({ label: "Accept invitation" })}`)}`, { tag: "form", attrs: ` method="post"` })}`;
}
