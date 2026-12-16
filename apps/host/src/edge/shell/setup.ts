import css from "./setup.css" with { type: "text" };
import { button } from "./ui/button";
import { callout, calloutCss } from "./ui/callout";
import { input } from "./ui/field";
import { escapeHtml } from "./ui/html";
import { renderPageHead } from "./ui/page-head";
import { panel, panelActions, panelBody, panelCss, panelFoot } from "./ui/panel";
import { renderDocument } from "./layout";
import { partIcons, partsCss } from "./page-parts";

/** The path of the first-admin claim; its route is routes/setup.ts. */
export const setupPath = "/setup";

/**
 * The lengths a setup code may have, in characters: the configuration check and the form's field
 * both read them, so a code the host accepts always fits the field. The installer prints 43.
 */
export const setupCodeLength = { min: 32, max: 1024 } as const;

const title = "Become this host’s admin";
const wrong = "That code doesn’t match. Copy it again from the installer’s output.";

/**
 * The one form that makes the signed-in person the host's first admin, with the setup code the
 * installer printed. `wrongCode` redraws it after a code that did not match; the field comes back
 * empty, since the page never echoes what was sent.
 */
export function renderSetupPage({
  actorLabel,
  csrf,
  wrongCode = false,
}: {
  readonly actorLabel: string;
  readonly csrf: string;
  readonly wrongCode?: boolean;
}): string {
  const invalid = wrongCode ? ' aria-invalid="true" aria-describedby="setup-error"' : "";
  const error = wrongCode
    ? callout(`${partIcons.alert}<p>${wrong}</p>`, {
        tone: "error",
        attrs: ' id="setup-error" role="alert"',
      })
    : "";
  const field = `<div class="setup-field"><label for="setup-code">Setup code</label>${input({
    hook: "setup-code",
    attrs: ` id="setup-code" name="code" type="text" autocomplete="one-time-code" autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="done" minlength="${setupCodeLength.min}" maxlength="${setupCodeLength.max}" required${wrongCode ? " autofocus" : ""}${invalid}`,
  })}</div>`;
  const main = `${renderPageHead({
    title,
    lede: "Paste the setup code the installer printed. The first person to enter it manages this host, and the code stops working.",
  })}
${panel(
  `<input type="hidden" name="csrf" value="${escapeHtml(csrf)}">
${panelBody(`${error}${field}`, { hook: "setup-body" })}
${panelFoot(`<p>You’ll be admin as ${escapeHtml(actorLabel)}.</p>${panelActions(button({ type: "submit", label: "Become admin" }))}`)}`,
  { tag: "form", attrs: ` method="post" action="${setupPath}"` },
)}`;
  return renderDocument({
    // An alert present at load may go unread, so the title leads with it.
    title: wrongCode ? `${wrong} ${title}` : title,
    actorLabel,
    components: [panelCss, calloutCss],
    css: [partsCss, css],
    main,
  });
}
