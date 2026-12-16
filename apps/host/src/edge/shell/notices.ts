import css from "./notices.css" with { type: "text" };
import { escapeHtml } from "./ui/html";
import { buttonCss, linkButton } from "./ui/button";
import { renderDocument } from "./layout";
import base from "./ui/base.css" with { type: "text" };
import { styleSheet } from "./ui/styles";
import tokens from "./ui/tokens.css" with { type: "text" };

/**
 * Answered with 404 both when the artifact does not exist and when the caller has no grant on it,
 * so the two stay indistinguishable.
 */
export function renderNotFoundPage({
  actorLabel,
  admin,
}: {
  readonly actorLabel?: string | undefined;
  readonly admin?: boolean | undefined;
}): string {
  const who =
    actorLabel === undefined
      ? "If someone sent you this link, ask them to share it with you."
      : `You’re signed in as ${escapeHtml(actorLabel)}. If someone sent you this link, ask them to share it with that account.`;
  return notice({
    title: "This page isn’t available",
    body: [`It doesn’t exist, or it hasn’t been shared with you.`, who],
    ...(actorLabel === undefined
      ? {}
      : {
          action: { href: "/", label: "View your artifacts" },
          secondary: { href: "/search", label: "Search artifacts" },
        }),
    actorLabel,
    admin,
  });
}

/**
 * Why sign-in could not start a session. `local`: the host names no provider, or names Access
 * without configuring it, but this is a local host where /auth/dev answers. `unconfigured`: the
 * same, and nothing else can sign in here. `rejected`: Access is configured, but its assertion was
 * missing or did not verify, so trying again through Access can work.
 */
export type SignedOut =
  | { readonly reason: "local" | "unconfigured" }
  | { readonly reason: "rejected"; readonly retryHref: string };

/**
 * Answered with 401 when sign-in itself failed. It names what failed and the way forward for this
 * host, since a link back to the same sign-in would only show this page again.
 */
export function renderSignedOutPage(state: SignedOut): string {
  switch (state.reason) {
    case "local":
      return notice({
        title: "Use your local sign-in link",
        body: [
          "This copy of Bricole runs locally without a sign-in provider, so this page can’t sign you in.",
          "Open a <code>/auth/dev?actor=act_…</code> link for an existing actor instead. <code>bun run demo</code> prints one.",
        ],
      });
    case "unconfigured":
      return notice({
        title: "Sign-in isn’t set up on this site",
        body: [
          "This site has no sign-in configured yet, so its private pages can’t be opened.",
          "Tell the person who shared the link.",
        ],
      });
    case "rejected":
      return notice({
        title: "Sign-in didn’t go through",
        body: [
          "Cloudflare Access didn’t confirm who you are, so you weren’t signed in.",
          "Try again. If you end up here again, tell the person who shared the link.",
        ],
        action: { href: state.retryHref, label: "Try again" },
      });
  }
}

/** Answered with 503 when the Worker could not verify a sign-in against Cloudflare Access, whether Access failed to answer or answered with an error. */
export function renderSignInUnavailablePage({ retryHref }: { readonly retryHref: string }): string {
  return notice({
    title: "Sign-in is temporarily unavailable",
    body: [
      "This site couldn’t verify your sign-in with Cloudflare Access.",
      "Try again in a minute. If it keeps happening, tell the person who runs this site.",
    ],
    action: { href: retryHref, label: "Try again" },
  });
}

/**
 * Answered with 503 when the host has no APPS_DOMAIN, so there is no origin to frame an artifact
 * on. Whoever runs the host can fix it; the reader can only tell them.
 */
export function renderUnconfiguredPage({
  actorLabel,
  admin,
}: {
  readonly actorLabel?: string | undefined;
  readonly admin?: boolean | undefined;
}): string {
  return notice({
    title: "Artifacts can’t open on this site",
    body: [
      "This copy of Bricole is missing a setting: <code>APPS_DOMAIN</code>, the domain artifacts are served from. Until it’s set, no artifact can be shown in the browser.",
      "Tell the person who runs this site. Agents can still reach artifacts over HTTP and MCP: <code>GET /api</code> describes how.",
    ],
    actorLabel,
    admin,
  });
}

/** Answered with 500. Shows no internals; the details belong in the Worker's logs. */
export function renderErrorPage({
  actorLabel,
  admin,
}: {
  readonly actorLabel?: string | undefined;
  readonly admin?: boolean | undefined;
}): string {
  return notice({
    title: "This page couldn’t be loaded",
    body: [
      "The server ran into a problem while loading it.",
      "If reloading doesn’t help, tell the person who shared the link.",
    ],
    // An empty href is the current URL, so this reloads without JavaScript.
    action: { href: "", label: "Reload" },
    ...(actorLabel === undefined ? {} : { secondary: { href: "/", label: "View your artifacts" } }),
    actorLabel,
    admin,
  });
}

type NoticeAction = { readonly href: string; readonly label: string };

type Notice = {
  readonly title: string;
  /** Paragraphs, already escaped. */
  readonly body: readonly string[];
  readonly action?: NoticeAction;
  /** A second, quieter way on, beside the action. */
  readonly secondary?: NoticeAction;
  readonly actorLabel?: string | undefined;
  /** Whether the signed-in person is a host admin, for the account menu's Admin row. */
  readonly admin?: boolean | undefined;
};

/**
 * A page that stops here: a title over a crayon underline, a few lines, and the way on. Crayon is
 * kept for a few hand-drawn moments, and a notice is one. Sign-in, consent and website errors, 404
 * and 500 share it.
 */
export function renderNotice({
  title,
  body,
  action,
  secondary,
  actorLabel,
  admin,
}: Notice): string {
  const main = noticeSection({
    title,
    body,
    ...(action === undefined ? {} : { action }),
    ...(secondary === undefined ? {} : { secondary }),
  });
  return renderDocument({ title, main, actorLabel, admin: admin === true, css: [css] });
}

/**
 * A notice's section alone, for a page that holds several and shows one at a time, as the share
 * link's opener does: `id` names its title, `attrs` (already escaped, with its leading space) adds
 * to the section, and `after` (already escaped) follows its paragraphs, such as a form. The page
 * passes `noticesCss` itself.
 */
export function noticeSection({
  title,
  body,
  action,
  secondary,
  id = "notice",
  attrs = "",
  after = "",
}: Pick<Notice, "title" | "body" | "action" | "secondary"> & {
  readonly id?: string;
  readonly attrs?: string;
  readonly after?: string;
}): string {
  const paragraphs = body.map((text) => `<p>${text}</p>`).join("\n");
  const links = [
    action === undefined
      ? ""
      : linkButton({ href: escapeHtml(action.href), label: escapeHtml(action.label) }),
    secondary === undefined
      ? ""
      : linkButton({
          tone: "secondary",
          href: escapeHtml(secondary.href),
          label: escapeHtml(secondary.label),
        }),
  ].join("");
  return `<section class="notice" aria-labelledby="${id}-title"${attrs}>
<h1 id="${id}-title"><span class="notice-title">${escapeHtml(title)}<img class="notice-crayon" src="/assets/crayon/underline-yellow.png" alt="" width="960" height="83" decoding="async"></span></h1>
${paragraphs}${after}${links === "" ? "" : `\n<p class="notice-actions">${links}</p>`}
</section>`;
}

export { css as noticesCss };

/**
 * A notice on an app's own origin, inside the shell's frame, where none of the host's pages or
 * assets are served: its styles are inline, and `<base>` resolves the crayon and fonts against the
 * host. Its one way on leaves the frame.
 */
export function framedNotice({
  title,
  body,
  action,
  host,
}: Pick<Notice, "title" | "body"> & {
  readonly action: { readonly href: string; readonly label: string };
  readonly host: string;
}): string {
  const way = linkButton({
    href: escapeHtml(action.href),
    label: escapeHtml(action.label),
    attrs: ` target="_top"`,
  });
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="robots" content="noindex, nofollow">
<base href="${escapeHtml(host)}/">
<title>${escapeHtml(title)}</title>
<style>${styleSheet({ tokens: [tokens], base: [base], components: [buttonCss], pages: [css] })}</style>
</head>
<body>
<main>
${noticeSection({ title, body, after: `\n<p class="notice-actions">${way}</p>` })}
</main>
</body>
</html>
`;
}

const notice = renderNotice;
