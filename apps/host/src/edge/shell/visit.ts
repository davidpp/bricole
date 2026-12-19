import css from "./visit.css" with { type: "text" };
import { LinkPassword, withViewPath, type ArtifactId } from "@bricole/protocol";
import type { ShellAssets } from "./assets";
import { framedCss } from "./artifact";
import { renderDocument } from "./layout";
import { noticeSection, noticesCss } from "./notices";
import { button, linkButton } from "./ui/button";
import { chip } from "./ui/chip";
import { input } from "./ui/field";
import { escapeHtml } from "./ui/html";

// The pages someone sent a share link sees at /s/{id}: the opener with its
// states, a member's hand-off to their own page, and the visitor's shell around the app. Each is
// written for a person who knows nothing about Bricole, and each answers under its own nonce
// Content-Security-Policy, which visitPolicy() spells out beside the page it covers.

/** The opener's title, the same for every ID, valid or not: it names nothing about the artifact. */
const openerTitle = "Shared with you";

/**
 * The Content-Security-Policy each page answers with. The opener and the member's hand-off run one
 * inline script; the opener also posts the link's secret to its own address. The visitor's shell
 * loads the shell's script and stylesheets from the host and frames the app's origin.
 */
export function visitPolicy(
  nonce: string,
  page: "opener" | "member" | "visitor",
  appOrigin?: string,
): string {
  const common = `default-src 'none'; img-src 'self' data:; font-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'`;
  switch (page) {
    case "opener":
      return `${common}; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'`;
    case "member":
      return `${common}; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'`;
    case "visitor":
      return `${common}; script-src 'self'; style-src 'self' 'nonce-${nonce}'; connect-src 'self'; frame-src 'self'${appOrigin === undefined ? "" : ` ${appOrigin}`}`;
  }
}

/**
 * The opener: the same page for every ID, valid or not. Its script sends the link's secret, from
 * the fragment the server never sees, in a POST body; then the password, if the link asks for
 * one; then reloads, keeping the link in the address bar. Each state is a section the script
 * shows: opening, the password, a link that doesn't work, an address without the link's secret
 * (a visit that ended, reopened from inside the app, or a link copied short), and no answer.
 */
export function openerPage(nonce: string): string {
  const signIn = linkButton({
    tone: "secondary",
    href: "/auth/sign-in",
    label: "Sign in",
    attrs: " data-sign-in",
  });
  const main = `<p class="visit-opening" data-state="opening" role="status">Opening the page shared with you…</p>
${noticeSection({
  id: "password",
  title: "Enter the password",
  body: [
    "Whoever shared this page protected it with a password. If you don’t have it, ask them for it.",
  ],
  attrs: ` data-state="password" hidden`,
  after: `
<form class="visit-password" id="visit-password">
<label class="visit-label" for="visit-password-input">Password</label>
<div class="visit-row">${input({ attrs: ` id="visit-password-input" name="password" type="password" autocomplete="current-password" enterkeyhint="go" required maxlength="${LinkPassword.maxLength}" aria-describedby="visit-said"` })}${button({ type: "submit", label: "Open" })}</div>
<p class="visit-said" id="visit-said" role="alert"></p>
</form>`,
})}
${noticeSection({
  id: "broken",
  title: "This link doesn’t work",
  body: [
    "It may have been turned off, replaced with a new one or expired.",
    "Ask whoever shared it with you for a new link.",
  ],
  attrs: ` data-state="broken" hidden`,
  after: `\n<p class="notice-actions">${signIn}</p>`,
})}
${noticeSection({
  id: "incomplete",
  title: "Open the link you were sent",
  body: [
    "This address is missing the end of the link, the part that lets you in.",
    "Open the link again from the message it came in, or copy all of it.",
  ],
  attrs: ` data-state="incomplete" hidden`,
  after: `\n<p class="notice-actions">${signIn}</p>`,
})}
${noticeSection({
  id: "unreachable",
  title: "This page couldn’t open",
  body: ["Check your connection, then try again."],
  attrs: ` data-state="unreachable" hidden`,
  after: `\n<p class="notice-actions">${button({ type: "button", label: "Try again", attrs: " data-reload" })}</p>`,
})}
<noscript>${noticeSection({
    id: "noscript",
    title: "Turn on JavaScript",
    body: ["This shared page opens in a browser with JavaScript turned on."],
  })}</noscript>
<script nonce="${nonce}">${openerScript}</script>`;
  return renderDocument({
    title: openerTitle,
    nonce,
    keepFragment: true,
    css: [noticesCss, css],
    main,
  });
}

/**
 * The opener's script. The secret goes only into a POST body to this same address; the answer is
 * 204 for a visit, 401 when the link needs its password (`wrong` once one was sent), 429 with
 * Retry-After after too many wrong ones, 404 for a link that doesn't work, and 400 for a password
 * longer than any link's, which the field's maxlength keeps it from sending.
 */
const openerScript = `
const secret = location.hash.slice(1);
const states = document.querySelectorAll("[data-state]");
const form = document.getElementById("visit-password");
const field = document.getElementById("visit-password-input");
const said = document.getElementById("visit-said");
const submit = form.querySelector("button");
// Each state but "opening" is a notice; its heading takes focus, so a screen reader announces it.
for (const heading of document.querySelectorAll("[data-state] h1")) heading.tabIndex = -1;
const show = (name) => {
  for (const each of states) each.hidden = each.dataset.state !== name;
  document.querySelector('[data-state="' + name + '"] h1')?.focus();
};
const tell = (text) => { said.textContent = text; field.setAttribute("aria-invalid", String(text !== "")); };
for (const link of document.querySelectorAll("[data-sign-in]")) link.href = "/auth/sign-in?next=" + encodeURIComponent(location.pathname);
for (const skip of document.querySelectorAll("[data-skip-focus]")) skip.addEventListener("click", (event) => { event.preventDefault(); document.getElementById("main-content").focus(); });
for (const again of document.querySelectorAll("[data-reload]")) again.addEventListener("click", () => location.reload());
async function send(password) {
  const body = new URLSearchParams({ secret });
  if (password !== undefined) body.set("password", password);
  let answer;
  try {
    answer = await fetch(location.pathname, { method: "POST", body });
  } catch {
    if (password === undefined) return show("unreachable");
    return tell("The page couldn’t be reached. Check your connection, then try again.");
  }
  if (answer.status === 204) return location.reload();
  if (answer.status === 401) {
    const wrong = await answer.json().then((reply) => reply.wrong === true, () => false);
    show("password");
    tell(wrong ? "That password isn’t right. Check it and try again." : "");
    field.focus();
    if (wrong) field.select();
    return;
  }
  if (answer.status === 429) {
    const minutes = Math.max(1, Math.ceil(Number(answer.headers.get("Retry-After") || 60) / 60));
    show("password");
    return tell("Too many tries. Wait " + (minutes === 1 ? "a minute" : minutes + " minutes") + ", then try again.");
  }
  if (answer.status === 404) return show("broken");
  if (password === undefined) return show("unreachable");
  tell("The page couldn’t open. Try again in a moment.");
}
form.addEventListener("submit", async (event) => {
  event.preventDefault();
  submit.disabled = true;
  await send(field.value);
  submit.disabled = false;
});
if (secret === "") show("incomplete"); else send();
`;

/**
 * For a signed-in member with a grant: their own page, at /a/{id}. Replaced by script, so the
 * link's fragment is not carried onto a member's address.
 */
export function memberPage(nonce: string, artifact: ArtifactId): string {
  const own = `/a/${artifact}`;
  return renderDocument({
    title: openerTitle,
    nonce,
    css: [css],
    main: `<p class="visit-opening" role="status">You have access to this page. <a href="${own}">Opening it…</a></p>
<script nonce="${nonce}">location.replace(${JSON.stringify(own)})</script>`,
  });
}

/** What the visitor's shell shows: the app in its frame under a bar with only its title. */
export type VisitorPage = {
  readonly nonce: string;
  readonly artifact: ArtifactId;
  readonly title: string;
  /** The view inside the app, from `?path=`, already checked as a shareable path. */
  readonly path: string;
  /** The origin the visitor's app is served from, the only one the shell's port may go to. */
  readonly appOrigin: string;
  readonly assets: ShellAssets | undefined;
  /** Whether the browser is signed in, without access of its own; it then sees no Sign in link. */
  readonly signedIn: boolean;
};

/**
 * A live visit: the app in a frame, entered through the host's entry page as a member's is, under
 * a bar with the title, that it opens read only, and a way to sign in that returns here. No Share,
 * comments, Connect, history or More: a visitor holds none of those actions. The frame carries
 * `data-relay="off"`, so the shell relays no calls for it, and `data-visit`, the address the shell
 * mirrors the view to, keeping the link's fragment.
 */
export function visitorPage({
  nonce,
  artifact,
  title,
  path,
  appOrigin,
  assets,
  signedIn,
}: VisitorPage): string {
  const address = `/s/${artifact}`;
  const signIn = signedIn
    ? ""
    : linkButton({
        tone: "secondary",
        small: true,
        href: escapeHtml(`/auth/sign-in?next=${encodeURIComponent(address)}`),
        label: "Sign in",
      });
  return renderDocument({
    title,
    nonce,
    keepFragment: true,
    assets,
    layout: "frame",
    css: [framedCss, css],
    barItems: chip("View only", { hook: "visit-chip" }),
    barActions: signIn,
    main: `<iframe class="app-frame" src="${escapeHtml(withViewPath(`/a/${artifact}/entry`, path))}" title="${escapeHtml(title)}" data-artifact="${escapeHtml(artifact)}" data-app-origin="${escapeHtml(appOrigin)}" data-relay="off" data-visit="${escapeHtml(address)}" allow="clipboard-write ${escapeHtml(appOrigin)}"></iframe>`,
  });
}
