import css from "./activity.css" with { type: "text" };
import { callout as uiCallout, calloutCss } from "./ui/callout";
import { panelCss } from "./ui/panel";
import { renderPageHead } from "./ui/page-head";
import { actorKind, avatar, personYou } from "./ui/avatar";
import { chip as uiChip } from "./ui/chip";
import { crayonUnderline, empty } from "./ui/empty";
import { listCard, listRow } from "./ui/list-card";
import { icons } from "./ui/icons";
import { escapeHtml } from "./ui/html";
import { linkButton } from "./ui/button";
import { parseArtifactId, type ActorId, type ListedFact, type NamedActor } from "@bricole/protocol";
import { Hono } from "hono";
import { artifactObject } from "../dispatch";
import type { HostEnv } from "../env";
import { authenticate, callerOf, type Authenticated } from "../identity/authenticate";
import { directory } from "../identity/store";
import { shellHeaders } from "./artifact";
import { initialOf, isAdmin, renderDocument } from "./layout";
import { renderErrorPage, renderNotFoundPage } from "./notices";
import { partIcons, partsCss } from "./page-parts";
import { historySwitch, historySwitchCss } from "./revision-list";

// An artifact's activity, from its event log: who did what, oldest first, one page of
// `pageSize` scanned facts at a time. What the reader may see is listEvents' decision alone; this
// page names the actors and words each fact, and never filters again.

export const activity = new Hono<HostEnv>();

/** Facts scanned per page, visible or not: `next - after` equals it exactly when more may follow. */
export const pageSize = 50;

activity.get("/a/:artifactId/activity", async (c) => {
  const url = new URL(c.req.url);
  const id = parseArtifactId(c.req.param("artifactId"));
  // A lookup that throws, of the session, the artifact or the names, is the page's 503, never the
  // error itself, which may name an actor or the artifact.
  const unavailable = (actorLabel?: string, reader?: string, admin = false) => {
    console.error("activity page failed", { reason: "rpc" });
    return id.ok
      ? c.html(
          renderActivity({
            actorLabel,
            admin,
            reader,
            live: `/a/${id.value}`,
            title: "this artifact",
          }),
          503,
          shellHeaders,
        )
      : c.html(renderErrorPage({ actorLabel, admin }), 503, shellHeaders);
  };
  let auth: Authenticated | undefined;
  try {
    auth = await authenticate(c);
  } catch {
    return unavailable();
  }
  if (!auth)
    return c.redirect(`/auth/sign-in?next=${encodeURIComponent(url.pathname + url.search)}`, 303);
  const actorLabel = auth.actor.label;
  const admin = isAdmin(auth.actor);
  const notFound = () => c.html(renderNotFoundPage({ actorLabel, admin }), 404, shellHeaders);
  if (!id.ok) return notFound();
  const raw = url.searchParams.get("after");
  const after = raw === null ? 0 : Number(raw);
  if (!Number.isSafeInteger(after) || after < 0 || (raw !== null && String(after) !== raw))
    return notFound();

  const object = artifactObject(c.env, id.value);
  const caller = callerOf(auth);
  const live = `/a/${id.value}`;
  let title: string;
  let page: ActivityPage;
  try {
    const [head, listed] = await Promise.all([
      object.discover(caller, {}),
      object.listEvents(caller, { query: { after, limit: pageSize } }),
    ]);
    if (!head.ok || !head.value.actions.has("artifact.read") || !listed.ok) return notFound();
    title = head.value.artifact.title;
    const { events, next } = listed.value;
    page = { after, next, events, names: await nameActors(c.env, events) };
  } catch {
    return unavailable(actorLabel, auth.actor.id, admin);
  }
  return c.html(
    renderActivity({ actorLabel, admin, reader: auth.actor.id, live, title, page }),
    200,
    shellHeaders,
  );
});

/**
 * Every actor the facts name, in one directory call: each fact's actor and its grant target. A
 * name is released only with a fact the reader already sees.
 */
async function nameActors(
  env: Env,
  events: readonly ListedFact[],
): Promise<ReadonlyMap<string, NamedActor>> {
  const ids = new Set<ActorId>();
  for (const fact of events) {
    ids.add(fact.actor);
    if ("target" in fact.refs) ids.add(fact.refs.target);
  }
  if (ids.size === 0) return new Map();
  const named = await directory(env).named([...ids]);
  return new Map(named.map((actor) => [actor.id, actor] as const));
}

/**
 * A fact as this page reads it: a newer host may answer a type, a credential kind or an outcome
 * this page does not know, and each falls through to its generic words. `credential.id`,
 * `credential.source` and `via` come only to a reader holding artifact.publish.
 */
type ActivityFact = {
  readonly seq: number;
  readonly at: string;
  readonly type: string;
  readonly actor: string;
  readonly via?: string | undefined;
  readonly credential: {
    readonly kind: string;
    readonly id?: string;
    readonly source?: { readonly kind: string; readonly id?: string };
  };
  readonly refs: Readonly<Record<string, unknown>>;
};

export type ActivityPage = {
  readonly after: number;
  readonly next: number;
  readonly events: readonly ActivityFact[];
  /** Labels by actor ID; an ID missing here is shown as itself. */
  readonly names: ReadonlyMap<string, NamedActor>;
};

/** The page; without `page`, the activity could not load and the page says so. */
export function renderActivity({
  actorLabel,
  admin,
  reader,
  live,
  title,
  page,
}: {
  /** Undefined when the session itself could not be read. */
  readonly actorLabel: string | undefined;
  readonly admin?: boolean | undefined;
  readonly reader: string | undefined;
  /** `/a/{id}`. */
  readonly live: string;
  readonly title: string;
  readonly page?: ActivityPage;
}): string {
  const head = renderPageHead({
    title: "Activity",
    lede: `Who did what on ${title}, oldest first: releases, sharing and share links, comments, the public website and tool calls. Times are UTC.`,
    actions: `${historySwitch(live, "activity")}${linkButton({ tone: "secondary", href: live, label: `${partIcons.back}Back to artifact` })}`,
  });
  return renderDocument({
    actorLabel,
    admin,
    title: `Activity · ${title}`,
    components: [panelCss, calloutCss],
    css: [partsCss, historySwitchCss, css],
    main: `${head}\n${page === undefined ? unavailableNote : body(page, live, reader)}`,
  });
}

const unavailableNote = `${uiCallout(`${partIcons.alert}<p>Activity couldn’t load. Reload the page in a moment.</p>`, { tone: "error", attrs: ` role="alert"` })}`;

function body(page: ActivityPage, live: string, reader: string | undefined): string {
  const { after, next, events } = page;
  if (after === 0 && next === 0)
    return `${empty(`<h2 id="activity-empty-title">No activity yet${crayon}</h2><p>Publishes, sharing, comments, the public website and tool calls appear here as they happen. Releases from before activity was recorded are in <a href="${live}/revisions">Revisions</a>.</p>`, { tag: "section", attrs: ` aria-labelledby="activity-empty-title"` })}`;
  // A full scan may have more after it; a short one reached the end of the log as it stands.
  const full = next - after === pageSize;
  const earlier =
    after > 0
      ? linkButton({
          tone: "secondary",
          small: true,
          href: `${live}/activity${after - pageSize > 0 ? `?after=${after - pageSize}` : ""}`,
          label: `${partIcons.back}Earlier`,
        })
      : "";
  const later = full
    ? linkButton({
        tone: "secondary",
        small: true,
        href: `${live}/activity?after=${next}`,
        label: `Later${icons.chevron}`,
      })
    : "";
  const pager = (note: string) =>
    earlier || later || note
      ? `<nav class="activity-pages" aria-label="Activity pages"><p>${note}</p>${earlier || later ? `<div>${earlier}${later}</div>` : ""}</nav>`
      : "";
  if (events.length === 0) {
    const callout =
      next === after
        ? `${uiCallout(`${partIcons.info}<p>No activity after this point yet.</p>`)}`
        : `${uiCallout(`${partIcons.eye}<p>Nothing here you can see: this stretch holds only activity your access doesn’t show, such as tool calls.${full ? " Later activity may still follow." : ""}</p>`)}`;
    return `${callout}\n${pager("")}`;
  }
  return `${days(page, live, reader, !full)}\n${pager(full ? "Oldest first." : "That’s everything so far.")}`;
}

const crayon = `${crayonUnderline(` src="/assets/crayon/underline-yellow.png" alt="" width="960" height="83" decoding="async"`)}`;

const dayFormat = new Intl.DateTimeFormat("en", { dateStyle: "full", timeZone: "UTC" });

/** The facts grouped by UTC day, a tool call's finish folded into its call when both are here. */
function days(page: ActivityPage, live: string, reader: string | undefined, last: boolean): string {
  const finishes = new Map<number, ActivityFact>();
  for (const fact of page.events)
    if (fact.type === "tool.finished" && typeof fact.refs["call"] === "number")
      finishes.set(fact.refs["call"], fact);
  const folded = new Set<number>();
  for (const fact of page.events)
    if (fact.type === "tool.called") {
      const finish = finishes.get(fact.seq);
      if (finish !== undefined) folded.add(finish.seq);
    }

  const sections: string[] = [];
  let day = "";
  let rows: string[] = [];
  let above: string | undefined;
  const close = () => {
    if (rows.length === 0) return;
    const heading = escapeHtml(dayFormat.format(new Date(`${day}T00:00:00Z`)));
    sections.push(
      `<section class="activity-day" aria-labelledby="day-${day}"><h2 id="day-${day}"><time datetime="${day}">${heading}</time></h2>${listCard(rows.join(""), { tag: "ol", hook: "event-rows" })}</section>`,
    );
    rows = [];
  };
  for (const fact of page.events) {
    if (folded.has(fact.seq)) continue;
    const date = fact.at.slice(0, 10);
    if (date !== day) {
      close();
      day = date;
      above = undefined;
    }
    const credential = credentialKey(fact);
    rows.push(
      row(fact, {
        live,
        reader,
        names: page.names,
        finish: fact.type === "tool.called" ? finishes.get(fact.seq) : undefined,
        last,
        sameAsAbove: credential !== undefined && credential === above,
      }),
    );
    above = credential;
  }
  close();
  return sections.join("\n");
}

type RowContext = {
  readonly live: string;
  readonly reader: string | undefined;
  readonly names: ReadonlyMap<string, NamedActor>;
  /** A `tool.called`'s finish when it is on this page. */
  readonly finish: ActivityFact | undefined;
  /** Whether this is the last page, where a call without its finish has no outcome recorded. */
  readonly last: boolean;
  readonly sameAsAbove: boolean;
};

function row(fact: ActivityFact, context: RowContext): string {
  const actor = context.names.get(fact.actor);
  const agent = actor?.kind === "agent";
  const name =
    actor === undefined ? `<code>${escapeHtml(fact.actor)}</code>` : escapeHtml(actor.label);
  const kind = agent ? ` ${actorKind("Agent")}` : "";
  const you = fact.actor === context.reader ? ` ${personYou("(you)")}` : "";
  const who = `<span class="actor-name-inline">${name}</span>`;
  const { sentence, outcome, possessive } = described(fact, context);
  // A finish whose call is on an earlier page reads "Release bot Agent’s call to …", as the spec has it.
  const line = `${who}${kind}${you}${possessive ? "’s" : ""} ${sentence}`;
  const face = avatar(escapeHtml(initialOf(actor?.label ?? "?")), {
    agent,
    attrs: ` aria-hidden="true"`,
  });
  return `${listRow(`<time class="event-time" datetime="${escapeHtml(fact.at)}">${escapeHtml(fact.at.slice(11, 16))}</time>${face}<div class="event-what"><p class="event-line">${line}</p><p class="event-how">${how(fact, context.sameAsAbove)}</p></div>${outcome}`)}`;
}

const roles: Readonly<Record<string, string>> = {
  owner: "Owner",
  editor: "Editor",
  contributor: "Contributor",
  viewer: "Viewer",
};

/** The sentence after the actor's name, and the outcome chip a tool call carries. */
function described(
  fact: ActivityFact,
  context: RowContext,
): { sentence: string; outcome: string; possessive?: boolean } {
  const { refs } = fact;
  const revision = (key: string) => {
    const n = refs[key];
    return typeof n === "number" && Number.isSafeInteger(n)
      ? `<a href="${context.live}/revisions/${n}">revision ${n}</a>`
      : undefined;
  };
  const target = () => {
    const id = refs["target"];
    if (typeof id !== "string") return undefined;
    const named = context.names.get(id);
    return named === undefined
      ? `<code>${escapeHtml(id)}</code>`
      : `<strong>${escapeHtml(named.label)}</strong>`;
  };
  const tool = typeof refs["tool"] === "string" ? `<code>${escapeHtml(refs["tool"])}</code>` : "";
  const plain = (sentence: string | undefined) => ({
    sentence: sentence ?? fallback(fact),
    outcome: "",
  });
  switch (fact.type) {
    case "revision.published": {
      const n = revision("revision");
      return plain(n && `published ${n}`);
    }
    case "revision.rolled-back": {
      const to = revision("rollbackOf");
      const saved = revision("revision");
      return plain(to && saved && `rolled back to ${to}, saved as ${saved}`);
    }
    case "grant.set": {
      const role = typeof refs["role"] === "string" ? roles[refs["role"]] : undefined;
      const whom = target();
      return plain(whom && role && `gave ${whom} ${role} access`);
    }
    case "grant.removed": {
      if (refs["target"] === fact.actor) return plain("gave up their access");
      const whom = target();
      return plain(whom && `removed ${whom}’s access`);
    }
    case "comment.posted": {
      if (refs["inReplyTo"] !== undefined) return plain("replied to a comment");
      const n = revision("revision");
      return plain(n && `commented on ${n}`);
    }
    case "comment.resolved":
      return plain("resolved a comment");
    case "comment.reopened":
      return plain("reopened a comment");
    case "website.released": {
      const n = revision("revision");
      return plain(n && `put ${n} on the public website`);
    }
    case "website.offline":
      return plain("took the public website offline");
    case "artifact.deleted":
      return plain("deleted the artifact");
    case "workspace-access.set":
      return plain(
        refs["role"] === "contributor"
          ? "let everyone in the workspace view, comment and write app data"
          : "let everyone in the workspace view it",
      );
    case "workspace-access.removed":
      return plain("turned off access for the workspace");
    case "link.enabled":
      return plain("let anyone with the link view it");
    case "link.reset":
      return plain("replaced the share link, so the old one stopped working");
    case "link.disabled":
      return plain("turned off the share link");
    case "link.password.set":
      return plain("set a password on the share link");
    case "link.password.cleared":
      return plain("removed the share link’s password");
    case "tool.called": {
      if (!tool) return plain(undefined);
      const outcome =
        context.finish !== undefined
          ? chip(context.finish.refs["outcome"])
          : context.last
            ? `${uiChip("No outcome recorded", { hook: "outcome" })}`
            : "";
      return { sentence: `called ${tool}`, outcome };
    }
    case "tool.finished":
      if (!tool) return plain(undefined);
      return {
        sentence: `call to ${tool} finished`,
        outcome: chip(refs["outcome"]),
        possessive: true,
      };
    default:
      return plain(undefined);
  }
}

function fallback(fact: ActivityFact): string {
  return `recorded <code>${escapeHtml(fact.type)}</code>, a kind of activity this page doesn’t describe yet`;
}

const problems: Readonly<Record<string, string>> = {
  "tool-error": "The tool reported an error",
  "app-error": "The app’s answer was unusable",
  // A runtime that never ran the call, or one that failed after app code started: the call may
  // have written something, so nothing here may suggest a retry is safe.
  unavailable: "Execution unconfirmed",
};

function chip(outcome: unknown): string {
  if (outcome === "ok") return `${uiChip("Done", { hook: "outcome" })}`;
  // Own keys only, so an outcome named `constructor` or `toString` stays unknown.
  const problem =
    typeof outcome === "string" && Object.hasOwn(problems, outcome) ? problems[outcome] : undefined;
  if (problem !== undefined)
    return `${uiChip(`${partIcons.alert}${problem}`, { hook: "outcome is-problem" })}`;
  return `${uiChip(`<code>${escapeHtml(String(outcome))}</code>`, { hook: "outcome" })}`;
}

/** The credential a row names by ID, for "the same" on the row below; undefined without an ID. */
function credentialKey(fact: ActivityFact): string | undefined {
  const { kind, id, source } = fact.credential;
  if (id !== undefined) return `${kind}:${id}`;
  if (source?.id !== undefined) return `${kind}:${source.kind}:${source.id}`;
  return undefined;
}

const sourceWords: Readonly<Record<string, string>> = {
  token: "token",
  connection: "connected agent",
};

const code = (text: string) => `<code>${escapeHtml(text)}</code>`;

/** How the actor acted: the credential's kind in words, its non-secret ID when listEvents sent it. */
function how(fact: ActivityFact, same: boolean): string {
  const { kind, id, source } = fact.credential;
  const article = same ? "the same" : "a";
  let words: string;
  switch (kind) {
    case "session":
      words = "in a browser";
      break;
    case "token":
      words = same
        ? "with the same token"
        : id === undefined
          ? "with a token"
          : `with token ${code(id)}`;
      break;
    case "connection":
      words = `through ${article} connected agent${!same && id !== undefined ? ` ${code(id)}` : ""}`;
      break;
    case "publish-credential": {
      words = "with a publish credential";
      if (source === undefined) break;
      const from = sourceWords[source.kind];
      if (source.kind === "session") words += " from a browser session";
      else if (from !== undefined && same) words += ` from the same ${from}`;
      else if (from !== undefined && source.id !== undefined)
        words += ` from ${from} ${code(source.id)}`;
      break;
    }
    case "unknown":
      words = "credential not recorded";
      break;
    default:
      words = code(kind);
  }
  const own = id ?? source?.id;
  if (fact.via !== undefined && fact.via !== own) words += ` via ${code(fact.via)}`;
  return words;
}
