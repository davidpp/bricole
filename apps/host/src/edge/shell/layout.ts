import css from "./layout.css" with { type: "text" };
import type { ShellAssets } from "./assets";
import { avatarCss } from "./ui/avatar";
import { buttonCss } from "./ui/button";
import { chipCss } from "./ui/chip";
import { emptyCss } from "./ui/empty";
import { fieldCss } from "./ui/field";
import { listCardCss } from "./ui/list-card";
import { pageHeadCss } from "./ui/page-head";
import { segmentedCss } from "./ui/segmented";
import { escapeHtml } from "./ui/html";
import { icons } from "./ui/icons";
import base from "./ui/base.css" with { type: "text" };
import { styleSheet } from "./ui/styles";
import tokens from "./ui/tokens.css" with { type: "text" };

/** Self-hosted from the shell's public assets (packages/shell/public/assets/fonts), OFL. ui/tokens.css
 * declares the same paths in its @font-face rules. */
export const fontFiles = {
  display: "/assets/fonts/funnel-display-latin.woff2",
  text: "/assets/fonts/funnel-sans-latin.woff2",
  code: "/assets/fonts/fragment-mono-400-latin.woff2",
} as const;

/** Where a signed-in page sits in the top bar's navigation. */
export type NavItem = "artifacts" | "search";

export type DocumentParts = {
  /** Plain text for `<title>`. */
  readonly title: string;
  readonly assets?: ShellAssets | undefined;
  /** Extra `<head>` markup, already escaped, after the page's `<style>`. */
  readonly head?: string;
  /** Component sheets this page needs beyond the ones every page has, in the components layer. */
  readonly components?: readonly string[];
  /** The page's own sheets, in the pages layer after the bar's, so they win over any component. */
  readonly css?: readonly string[];
  /** Shown in the host bar when the request carries a session. */
  readonly actorLabel?: string | undefined;
  /** Whether a signed-in host bar's wordmark links to the home at `/`; the home itself turns it off. */
  readonly homeLink?: boolean;
  /** Whether the signed-in person's name links to Settings; that page turns it off. */
  readonly settingsLink?: boolean;
  /**
   * Whether the signed-in person is a host admin, so the account menu lists Admin. A page that has
   * the session passes `auth.actor.hostRole === "admin"`; one that does not shows no Admin row,
   * and the Admin pages stay gated by their own reads either way.
   */
  readonly admin?: boolean | undefined;
  /** The navigation item this page is, marked current in the bar. */
  readonly nav?: NavItem | undefined;
  /** Markup after the home link in the host bar, already escaped, following the page label. */
  readonly barItems?: string;
  /** Controls at the end of the host bar, before the signed-in person, already escaped. */
  readonly barActions?: string;
  /**
   * `column` is the single reading column of the host's own pages, `wide` the full container for
   * listings. `frame` fills the window below the host bar, for the shell around an artifact's frame.
   */
  readonly layout?: "column" | "wide" | "frame";
  /** The `<main>` content, already escaped. */
  readonly main: string;
  /**
   * The nonce a page served under a nonce Content-Security-Policy gives its inline `<style>` and
   * its script, as the share-link pages are.
   */
  readonly nonce?: string;
  /**
   * Whether the address's fragment is the page's own, as a share link's secret is on /s/{id}: the
   * skip link then moves focus by script instead of navigating to `#main-content`, which would
   * replace it. The page's script answers `[data-skip-focus]`.
   */
  readonly keepFragment?: boolean;
};

/** Whether a signed-in actor is a host admin, so its account menu lists Admin. */
export function isAdmin(actor: { readonly hostRole?: string | undefined }): boolean {
  return actor.hostRole === "admin";
}

// The red-dot wordmark from sites/website/public/assets/wordmark.svg: the letters take the text
// colour so the dark scheme can turn them; the dot stays wax red.
const wordmarkLetters =
  "M452 12Q376 12 322.5 -17Q269 -46 237 -98L195 -98L195 0L27 0L27 -164L109 -164L109 -840L275 -840L275 -518L279 -518Q306 -563 353 -587.5Q400 -612 466 -612Q553 -612 614 -573.5Q675 -535 707 -464.5Q739 -394 739 -300Q739 -207 706 -136.5Q673 -66 609 -27Q545 12 452 12ZM421 -132Q497 -132 535 -177Q573 -222 573 -300Q573 -378 535 -423Q497 -468 421 -468Q354 -468 314.5 -430.5Q275 -393 275 -327L275 -273Q275 -207 314.5 -169.5Q354 -132 421 -132ZM878 0L878 -436L796 -436L796 -600L964 -600L964 -482L1006 -482Q1030 -545 1082 -576Q1134 -607 1199 -607L1250 -607L1250 -463L1192 -463Q1114 -463 1077.5 -419Q1041 -375 1041 -303L1041 0ZM1331 0L1331 -600L1497 -600L1497 0ZM1901 12Q1807 12 1736.5 -26.5Q1666 -65 1626.5 -135Q1587 -205 1587 -300Q1587 -395 1626 -465Q1665 -535 1736 -573.5Q1807 -612 1901 -612Q2020 -612 2097 -552Q2174 -492 2194 -387L2027 -387Q2014 -426 1982 -447Q1950 -468 1901 -468Q1834 -468 1793.5 -424Q1753 -380 1753 -300Q1753 -220 1794 -176Q1835 -132 1901 -132Q2007 -132 2030 -222L2197 -222Q2179 -112 2102 -50Q2025 12 1901 12ZM2548 12Q2450 12 2377.5 -26.5Q2305 -65 2265 -135Q2225 -205 2225 -301Q2225 -396 2264.5 -466Q2304 -536 2377 -574Q2450 -612 2549 -612Q2647 -612 2719 -574Q2791 -536 2830 -466Q2869 -396 2869 -300Q2869 -205 2830 -134.5Q2791 -64 2718.5 -26Q2646 12 2548 12ZM2548 -132Q2623 -132 2663 -177.5Q2703 -223 2703 -301Q2703 -379 2663 -423.5Q2623 -468 2548 -468Q2472 -468 2431.5 -423.5Q2391 -379 2391 -301Q2391 -223 2431.5 -177.5Q2472 -132 2548 -132ZM2959 0L2959 -840L3125 -840L3125 0ZM3534 12Q3437 12 3365 -26.5Q3293 -65 3254 -135.5Q3215 -206 3215 -302Q3215 -398 3253 -467.5Q3291 -537 3361.5 -574.5Q3432 -612 3528 -612Q3622 -612 3689.5 -576Q3757 -540 3793 -473Q3829 -406 3829 -313L3829 -257L3374 -257Q3384 -190 3425 -155Q3466 -120 3533 -120Q3586 -120 3617 -138Q3648 -156 3661 -193L3827 -193Q3807 -97 3730 -42.5Q3653 12 3534 12ZM3378 -367L3670 -367Q3662 -424 3626 -452.5Q3590 -481 3529 -481Q3468 -481 3429.5 -452Q3391 -423 3378 -367Z";
const markLetter =
  "M452 12Q376 12 322.5 -17Q269 -46 237 -98L195 -98L195 0L27 0L27 -164L109 -164L109 -840L275 -840L275 -518L279 -518Q306 -563 353 -587.5Q400 -612 466 -612Q553 -612 614 -573.5Q675 -535 707 -464.5Q739 -394 739 -300Q739 -207 706 -136.5Q673 -66 609 -27Q545 12 452 12ZM421 -132Q497 -132 535 -177Q573 -222 573 -300Q573 -378 535 -423Q497 -468 421 -468Q354 -468 314.5 -430.5Q275 -393 275 -327L275 -273Q275 -207 314.5 -169.5Q354 -132 421 -132Z";
const wordmark = `<svg class="wordmark" viewBox="0 0 113.68 32" aria-hidden="true"><path fill="currentColor" transform="translate(1 30) scale(0.02917)" d="${wordmarkLetters}"/><circle cx="43.44" cy="6.38" r="3.4" fill="#c8372d"/></svg>`;
const mark = `<svg class="brand-mark" viewBox="0 0 32 32" aria-hidden="true"><path fill="currentColor" transform="translate(1.2 30) scale(0.0275)" d="${markLetter}"/><circle cx="26.6" cy="8.2" r="3.4" fill="#c8372d"/></svg>`;
const favicon = `data:image/svg+xml,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><style>path{fill:#15171a}@media(prefers-color-scheme:dark){path{fill:#eceef1}}</style><path transform="translate(1.2 30) scale(0.0275)" d="${markLetter}"/><circle cx="26.6" cy="8.2" r="3.4" fill="#c8372d"/></svg>`,
)}`;

/** The first letter of a person's label, for the disc beside their name. */
export function initialOf(label: string): string {
  const first = [...label.trim()][0];
  return first === undefined ? "?" : first.toLocaleUpperCase();
}

/**
 * The signed-in person at the bar's end: only their initial, so the bar spends its width on what
 * the page is about. Their full label is in the face's accessible name and tooltip, and heads the
 * account menu the face opens. Where the page must not link to Settings, the face is just a face.
 */
function actorItem(label: string, link: boolean, admin: boolean): string {
  const initial = `<span class="actor-initial" aria-hidden="true">${escapeHtml(initialOf(label))}</span>`;
  const name = escapeHtml(label);
  if (!link)
    return `<p class="actor" title="${name}">${initial}<span class="visually-hidden">Signed in as ${name}</span></p>`;
  // Without the Popover API the face is a plain link to Settings, as the bar's person used to be.
  return `<a class="actor actor-link" href="/settings" title="${name}">${initial}<span class="visually-hidden">Signed in as ${name}. Settings</span></a>
<button class="actor" type="button" popovertarget="account-menu" aria-controls="account-menu" title="${name}">${initial}<span class="visually-hidden">Signed in as ${name}, account menu</span></button>
${renderBarMenu("account-menu", "Account", [menuLink("/settings", icons.settings, "Settings"), ...(admin ? [menuLink("/usage", icons.admin, "Admin")] : [])], `<p class="menu-head" title="${name}">${name}</p>`)}`;
}

/** One row of a bar menu that goes to a page. */
export function menuLink(href: string, icon: string, label: string, attrs = ""): string {
  return `<a class="menu-item" href="${escapeHtml(href)}"${attrs}>${icon}<span>${escapeHtml(label)}</span></a>`;
}

/** One row of a bar menu that opens a card on this page. */
export function menuCard(card: string, icon: string, label: string): string {
  return `<button class="menu-item" type="button" popovertarget="${escapeHtml(card)}" aria-controls="${escapeHtml(card)}">${icon}<span>${escapeHtml(label)}</span></button>`;
}

/**
 * A menu that drops from a bar button: a popover list of links and buttons the reader Tabs
 * through, not an ARIA menu, so it needs no script. It follows its button in the markup, so Tab
 * moves from the button into it, and Escape or a click outside closes it.
 */
export function renderBarMenu(
  id: string,
  label: string,
  items: readonly string[],
  head = "",
): string {
  return `<div class="bar-menu" id="${escapeHtml(id)}" popover role="group" aria-label="${escapeHtml(label)}">${head}<ul class="menu-list">${items.map((item) => `<li>${item}</li>`).join("")}</ul></div>`;
}

function navigation(current: NavItem | undefined): string {
  const item = (key: NavItem, href: string, label: string, icon: string) =>
    `<a href="${href}"${key === current ? ' aria-current="page"' : ""}>${icon}<span>${label}</span></a>`;
  return `<nav class="bar-nav" aria-label="Bricole">${item("artifacts", "/", "Artifacts", icons.cards)}${item("search", "/search", "Search", icons.search)}</nav>`;
}

/**
 * The page every host page shares: a sticky top bar with the wordmark, the navigation and the
 * signed-in person, over a white page that holds a reading column, a wide listing, or the
 * artifact's frame. The CSS is inline, in cascade layers (ui/styles.ts), so it never waits on an
 * asset route, and the fonts swap in when they arrive.
 */
export function renderDocument({
  title,
  assets,
  head = "",
  components = [],
  css: pageCss = [],
  actorLabel,
  homeLink = true,
  settingsLink = true,
  admin = false,
  nav,
  barItems = "",
  barActions = "",
  layout = "column",
  main,
  nonce,
  keepFragment = false,
}: DocumentParts): string {
  const nonced = nonce === undefined ? "" : ` nonce="${escapeHtml(nonce)}"`;
  const scripts =
    assets === undefined
      ? ""
      : [
          ...assets.styleHrefs.map((href) => `<link rel="stylesheet" href="${escapeHtml(href)}">`),
          `<script type="module" src="${escapeHtml(assets.scriptSrc)}"${nonced}></script>`,
        ].join("\n");
  const signedIn = actorLabel !== undefined;
  const framed = layout === "frame";
  // Around an artifact the bar is the artifact's: Bricole's mark, then the artifact's title.
  const brand = framed ? mark : wordmark;
  // Signed out, the home would only send the browser to sign in, so the link waits for a session.
  const home =
    homeLink && signedIn
      ? `<a class="home" href="/" aria-label="Artifacts on Bricole">${brand}</a>`
      : `<span class="home" role="img" aria-label="Bricole">${brand}</span>`;
  const label = framed
    ? `<h1 class="artifact-title" title="${escapeHtml(title)}">${escapeHtml(title)}</h1>`
    : "";
  const actor = actorLabel === undefined ? "" : actorItem(actorLabel, settingsLink, admin);
  const end =
    barActions === "" && actor === "" ? "" : `<div class="bar-end">${barActions}${actor}</div>`;
  const navItems = signedIn && !framed ? navigation(nav) : "";
  const hostBar = `<header class="host-bar"><div class="bar-start">${home}${navItems}${label}${barItems}</div>${end}</header>\n`;
  const preload = [fontFiles.text, fontFiles.display]
    .map((href) => `<link rel="preload" href="${href}" as="font" type="font/woff2" crossorigin>`)
    .join("\n");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<link rel="icon" type="image/svg+xml" href="${favicon}">
<meta name="robots" content="noindex, nofollow">
<title>${escapeHtml(title)} · Bricole</title>
${preload}
<style${nonced}>${styleSheet({ tokens: [tokens], base: [base], components: [buttonCss, fieldCss, pageHeadCss, segmentedCss, listCardCss, chipCss, avatarCss, emptyCss, ...components], pages: [css, ...pageCss] })}</style>
${head}${scripts}</head>
<body${framed ? ' class="framed"' : ""}>
<a class="skip-link" href="#main-content"${keepFragment ? " data-skip-focus" : ""}>Skip to ${framed ? "artifact" : "content"}</a>
${hostBar}<main id="main-content" tabindex="-1" class="${framed ? "shell" : layout === "wide" ? "column wide" : "column"}">
${main}
</main>
</body>
</html>
`;
}
