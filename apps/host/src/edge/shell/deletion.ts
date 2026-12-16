import { confirmationWord, deleteConfirmationField } from "./delete-confirmation";
import css from "./deletion.css" with { type: "text" };
import { escapeHtml } from "./ui/html";
import { callout, calloutCss } from "./ui/callout";
import { panel, panelActions, panelBody, panelCss, panelFoot } from "./ui/panel";
import { renderPageHead } from "./ui/page-head";
import { button, linkButton } from "./ui/button";
import { parseArtifactId } from "@bricole/protocol";
import { Hono } from "hono";
import { artifactObject } from "../dispatch";
import type { HostEnv } from "../env";
import { csrfRefusal, csrfToken } from "../identity/csrf";
import { sessionActor } from "../identity/session";
import { formFields, readBounded } from "../oauth/bounded-body";
import { isAdmin, renderDocument } from "./layout";
import { partIcons, partsCss } from "./page-parts";
import { renderNotFoundPage } from "./notices";

export const deletion = new Hono<HostEnv>();
const path = "/a/:artifactId/delete";
const headers = {
  "Content-Security-Policy": "frame-ancestors 'none'",
  "Cache-Control": "private, no-store",
};

deletion.get(path, async (c) => {
  if (c.req.header("Authorization") !== undefined)
    return c.text("Use your signed-in browser to manage this artifact.", 403, headers);
  const person = await sessionActor(c);
  if (!person) return c.redirect(`/auth/sign-in?next=${encodeURIComponent(c.req.path)}`, 303);
  const actorLabel = person.actor.label;
  const admin = isAdmin(person.actor);
  const id = parseArtifactId(c.req.param("artifactId"));
  if (!id.ok) return c.html(renderNotFoundPage({ actorLabel, admin }), 404, headers);
  const found = await artifactObject(c.env, id.value).deletionForOwner(person.actor.id);
  if (!found) return c.html(renderNotFoundPage({ actorLabel, admin }), 404, headers);
  if (found.state === "indexed") return c.redirect("/?deleted=1", 303);
  return c.html(
    renderDeletionPage({
      actorLabel,
      admin,
      artifact: id.value,
      title: found.title,
      pending: found.state === "pending",
      csrf: (await csrfToken(c)) ?? "",
    }),
    200,
    headers,
  );
});

deletion.post(path, async (c) => {
  if (c.req.header("Authorization") !== undefined)
    return c.text("Use your signed-in browser to delete an artifact.", 403, headers);
  const person = await sessionActor(c);
  if (!person) return c.text("Sign in to delete this artifact.", 401, headers);
  const read = await readBounded(c.req.raw, 2048);
  const form = read.ok ? await formFields(c.req.raw, read.value) : undefined;
  const csrf = form?.get("csrf");
  if (typeof csrf !== "string" || (await csrfRefusal(c, csrf)) !== undefined)
    return c.text("Open the confirmation page again to delete this artifact.", 403, headers);
  const id = parseArtifactId(c.req.param("artifactId"));
  if (id.ok && form?.get("confirmation") !== confirmationWord) {
    const found = await artifactObject(c.env, id.value).deletionForOwner(person.actor.id);
    if (!found)
      return c.html(
        renderNotFoundPage({ actorLabel: person.actor.label, admin: isAdmin(person.actor) }),
        404,
        headers,
      );
    // A pending deletion has already ended access. Its retry only updates the library.
    if (found.state === "active")
      return c.html(
        renderDeletionPage({
          actorLabel: person.actor.label,
          admin: isAdmin(person.actor),
          artifact: id.value,
          title: found.title,
          pending: false,
          csrf,
          invalidConfirmation: true,
        }),
        422,
        headers,
      );
  }
  const result = id.ok
    ? await artifactObject(c.env, id.value).softDelete(person.actor.id)
    : "not-found";
  if (result === "deleted") return c.redirect("/?deleted=1", 303);
  if (result === "pending") return c.redirect(c.req.path, 303);
  if (result === "forbidden")
    return c.text("Only an owner can delete this artifact.", 403, headers);
  return c.html(
    renderNotFoundPage({ actorLabel: person.actor.label, admin: isAdmin(person.actor) }),
    404,
    headers,
  );
});

/** Delete an artifact, or, once its access has ended, retry the library update still pending. */
export function renderDeletionPage({
  actorLabel,
  admin,
  artifact,
  title,
  pending,
  csrf,
  invalidConfirmation = false,
}: {
  readonly actorLabel: string;
  readonly admin?: boolean | undefined;
  readonly artifact: string;
  readonly title: string;
  readonly pending: boolean;
  readonly invalidConfirmation?: boolean;
  readonly csrf: string;
}): string {
  const heading = pending ? "Library update pending" : `Delete ${title}?`;
  const live = `/a/${artifact}`;
  const csrfField = `<input type="hidden" name="csrf" value="${escapeHtml(csrf)}">`;
  const main = pending
    ? `${renderPageHead({ title: heading })}
${panel(
  `
${csrfField}
${panelBody(`${callout(`${partIcons.info}<p>Access to ${escapeHtml(title)} has ended. Removal from libraries is pending. Bricole will retry automatically.</p>`)}`)}
${panelFoot(`${panelActions(`${linkButton({ tone: "secondary", href: "/", label: "Back to library" })}${button({ type: "submit", label: "Retry library update" })}`)}`)}
`,
  { tag: "form", attrs: ` method="post" action="${live}/delete"` },
)}`
    : `${renderPageHead({ title, titleId: "deletion-target", lede: "Deleting this artifact takes it away from everyone who can open it." })}
${panel(
  `
${csrfField}
${panelBody(`
<h2>What happens</h2>
<ul class="consequences">
<li>${partIcons.alert}<span>Everyone will lose access and shared links will stop working.</span></li>
<li>${partIcons.alert}<span>It leaves every member’s library, yours included.</span></li>
<li>${partIcons.info}<span>Bricole keeps the stored data. You cannot undo deletion in Bricole.</span></li>
</ul>
${deleteConfirmationField(invalidConfirmation)}
`)}
${panelFoot(`${panelActions(`${linkButton({ tone: "secondary", href: live, label: "Cancel" })}${button({ tone: "danger", type: "submit", label: "Delete artifact" })}`)}`)}
`,
  { tag: "form", danger: true, attrs: ` method="post" action="${live}/delete"` },
)}`;
  return renderDocument({
    title: heading,
    actorLabel,
    admin,
    components: [panelCss, calloutCss],
    css: [partsCss, css],
    main,
  });
}
