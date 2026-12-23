import type { Workspace } from "../../hosting/google";
import { renderDocument } from "./layout";
import { button } from "./ui/button";
import { escapeHtml } from "./ui/html";
import { icons } from "./ui/icons";
import { listCard, listRow, rowLink } from "./ui/list-card";
import { renderPageHead } from "./ui/page-head";
import { panelHint, panelCss } from "./ui/panel";

/** Only destinations admitted for this verified account reach the chooser. */
export function renderWorkspacePicker({
  workspaces,
  domain,
  subject,
  email,
}: {
  readonly workspaces: readonly Workspace[];
  readonly domain: string;
  readonly subject: string;
  readonly email: string;
}): string {
  const title = workspaces.length ? "Choose a workspace" : "No workspaces yet";
  const rows = workspaces.map(({ slug }) => {
    const host = escapeHtml(slug + "." + domain);
    return listRow(rowLink(host, "https://" + host + "/auth/oidc") + icons.chevron);
  });
  const choices = rows.length
    ? listCard(rows.join(""), { tag: "ul", attrs: ' aria-label="Your workspaces"' })
    : "<p>Check that you chose the right Google account. If you expected a workspace here, ask its administrator for access.</p>";
  return renderDocument({
    title,
    components: [panelCss],
    main: `${renderPageHead({ title, lede: "Signed in with " + email })}
${choices}
<details><summary>Google account ID</summary>
${panelHint("If an administrator is setting up a workspace for you, give them this ID.")}
<p><code>${escapeHtml(subject)}</code></p></details>
<form action="/forget" method="post">${button({ type: "submit", tone: "secondary", label: "Use another Google account" })}</form>`,
  });
}
