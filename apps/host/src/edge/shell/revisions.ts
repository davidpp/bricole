import css from "./revisions.css" with { type: "text" };
import { calloutCss } from "./ui/callout";
import { panelCss } from "./ui/panel";
import { renderPageHead } from "./ui/page-head";
import { avatar, personCell } from "./ui/avatar";
import { chip, revision as uiRevision } from "./ui/chip";
import { empty } from "./ui/empty";
import { listCard, listRow, rowLink } from "./ui/list-card";
import { icons } from "./ui/icons";
import { escapeHtml } from "./ui/html";
import { linkButton } from "./ui/button";
import { parseArtifactId, Revision, withViewPath } from "@bricole/protocol";
import { Hono } from "hono";
import { decode, revisionRecord, type RevisionRecord } from "../../object/operations/stored-wire";
import { artifactObject } from "../dispatch";
import type { HostEnv } from "../env";
import { authenticate, callerOf } from "../identity/authenticate";
import { shellHeaders } from "./artifact";
import { initialOf, isAdmin, renderDocument } from "./layout";
import { renderNotFoundPage } from "./notices";
import { partIcons, partsCss } from "./page-parts";
import { historySwitch, historySwitchCss } from "./revision-list";

export const revisions = new Hono<HostEnv>();

revisions.get("/a/:artifactId/revisions/:revision?", async (c) => {
  const url = new URL(c.req.url);
  const auth = await authenticate(c);
  if (!auth)
    return c.redirect(`/auth/sign-in?next=${encodeURIComponent(url.pathname + url.search)}`, 303);
  const actorLabel = auth.actor.label;
  const admin = isAdmin(auth.actor);
  const unavailable = () => c.html(renderNotFoundPage({ actorLabel, admin }), 404, shellHeaders);
  const id = parseArtifactId(c.req.param("artifactId"));
  if (!id.ok) return unavailable();

  const object = artifactObject(c.env, id.value);
  const caller = callerOf(auth);
  const live = `/a/${id.value}`;
  const named = c.req.param("revision");
  if (named !== undefined) {
    const number = Revision.safeParse(Number(named));
    if (!number.success || String(number.data) !== named) return unavailable();
    const saved = await object.readRevision(caller, { revision: number.data });
    if (!saved.ok) return unavailable();
    const record = decode(revisionRecord, saved.value);
    return c.html(snapshotPage(actorLabel, live, record, admin), 200, shellHeaders);
  }

  const head = await object.discover(caller, {});
  if (!head.ok || !head.value.actions.has("artifact.read")) return unavailable();
  const { title, revision } = head.value.artifact;
  const from = url.searchParams.get("from");
  const first = from === null ? revision : Number(from);
  if (
    !Number.isSafeInteger(first) ||
    first < 1 ||
    first > revision ||
    (from !== null && String(first) !== from)
  )
    return unavailable();
  return c.html(renderHistory(actorLabel, live, title, revision, first, admin), 200, shellHeaders);
});

const pageSize = 20;

/** Publish assigns each saved revision the previous number plus one, including a rollback. */
export function renderHistory(
  actorLabel: string,
  live: string,
  title: string,
  head: number,
  first: number,
  admin = false,
): string {
  const history = `${live}/revisions`;
  const last = Math.max(1, first - pageSize + 1);
  const newer =
    first < head
      ? linkButton({
          tone: "secondary",
          small: true,
          href: `${history}?from=${Math.min(head, first + pageSize)}`,
          label: "Newer revisions",
        })
      : "";
  const older =
    last > 1
      ? linkButton({
          tone: "secondary",
          small: true,
          href: `${history}?from=${last - 1}`,
          label: "Older revisions",
        })
      : "";
  const rows = [];
  for (let revision = first; revision >= last; revision--) {
    const current = revision === head ? ` ${chip("Current")}` : "";
    rows.push(
      `${listRow(`${rowLink(`Revision ${revision}`, `${history}/${revision}`)}${current}${icons.chevron}`)}`,
    );
  }
  const range = first === last ? `r${first}` : `r${first}–r${last}`;
  return renderDocument({
    actorLabel,
    admin,
    title: `Revision history · ${title}`,
    components: [panelCss, calloutCss],
    css: [partsCss, historySwitchCss, css],
    main: `${renderPageHead({
      title: "Revision history",
      lede: `Every publish of ${title} saves a revision, a rollback included. Open one for a read-only preview.`,
      actions: `${historySwitch(live, "revisions")}${linkButton({ tone: "secondary", href: live, label: `${partIcons.back}Back to artifact` })}`,
    })}
${listCard(rows.join(""), { tag: "ol", hook: "revision-rows", attrs: ` reversed start="${first}"` })}
<nav class="revision-pages" aria-label="History pages"><p>${uiRevision(range)} of ${head}</p>${newer || older ? `<div>${newer}${older}</div>` : ""}</nav>`,
  });
}

export function snapshotPage(
  actorLabel: string,
  live: string,
  record: RevisionRecord,
  admin = false,
): string {
  const { title, revision, createdAt, author } = record;
  const time = new Intl.DateTimeFormat("en", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "UTC",
  }).format(new Date(createdAt));
  const path = withViewPath(`${live}/entry`, `/__bricole/revisions/${revision}/`);
  const preview =
    record.manifest.entry === undefined
      ? `${empty("<h2>Nothing to preview</h2><p>This revision has no saved entry page to preview.</p>", { hook: "snapshot-empty" })}`
      : `<iframe class="revision-preview" title="Preview of ${escapeHtml(title)}, revision ${revision}" src="${escapeHtml(path)}"></iframe>`;
  return renderDocument({
    actorLabel,
    admin,
    title: `Revision ${revision} · ${title}`,
    layout: "wide",
    components: [panelCss, calloutCss],
    css: [partsCss, historySwitchCss, css],
    main: `${renderPageHead({
      title: `${title}, revision ${revision}`,
      actions: `${linkButton({ tone: "quiet", href: `${live}/revisions`, label: `${partIcons.back}Revision history` })}${linkButton({ tone: "secondary", href: live, label: "Open live artifact" })}`,
    })}
<p class="snapshot-meta">${personCell(`${avatar(escapeHtml(initialOf(author.label)), { attrs: ` aria-hidden="true"` })}<span>Published by ${escapeHtml(author.label)}${record.via ? ` via ${escapeHtml(record.via.label)}` : ""}</span>`)}<time datetime="${escapeHtml(createdAt)}">${escapeHtml(time)} UTC</time></p>
<figure class="snapshot">
<div class="snapshot-bar">${icons.lock}<span class="snapshot-address">${escapeHtml(live)}</span>${uiRevision(`<span class="visually-hidden">Revision </span><span aria-hidden="true">r</span>${revision}`)}${chip(`${partIcons.eye}Read-only`)}</div>
${preview}
<figcaption>Read-only preview. Features that need scripts or live data are unavailable. <a href="/api/artifacts/${record.id}/revisions/${revision}">View revision details (JSON)</a></figcaption>
</figure>`,
  });
}
