---
version: 1
slug: "activity"
primary_target: "src/edge/shell/activity.ts"
related_targets:
  [
    "apps/host/src/edge/shell/revisions.ts",
    "apps/host/src/edge/shell/artifact.ts",
    "apps/host/src/edge/shell/page-parts.ts",
    "packages/protocol/src/facts.ts",
    "packages/protocol/src/operations/events.ts",
  ]
---

# An artifact's activity (`/a/{art_…}/activity`)

Mode: Operate, close to Read. Someone who can open an artifact wants to know what happened to it: who published the revision they're looking at, who shared it with whom, whether the agent's tool call last night worked. They read the activity as a short story in time order, and from it jump to the revision or person concerned. It follows the library's world (`src-edge-shell-home-ts.md`) and sits beside Revisions as its twin page.

The spec for an artifact's activity view. It was written from the existing product record without a separate interview; the product-level choices it assumes are listed under Open decisions. Mocks: `apps/host/.impeccable/mocks/activity/index.html` lists every state. Each is rendered through the real `renderDocument`, `themeCss` and `partsCss`, and its second `<style>` is this page's CSS. The yellow pill at the bottom names the state and is not part of the product.

## Activity is not Revisions

Revisions lists saved app files you can preview, one row per revision. Activity lists who did what, through which credential, including everything that is not a revision: sharing, comments, the website, tool calls and deletion. A publish appears in both, and Activity's row links to that revision's preview, so neither page repeats the other's job. The two pages are joined by one segmented control in both page heads.

## Route, placement, data

- **Route.** `GET /a/{art_…}/activity?after={n}`. `after` is optional, defaults to 0, and must be a canonical non-negative integer (`String(Number(x)) === x`). Anything else gets `renderNotFoundPage`, 404, as `revisions.ts` treats `from`. There is no `limit` parameter: the page always asks for 50.
- **Operation.** `listEvents` through the artifact object, `object.listEvents(callerOf(auth), { query: { after, limit: 50 } })`, the same call `revisions.ts` makes for `discover`. Its gate is `artifact.read`. Per-fact visibility is the object's: comment facts need `comments.read`, grant facts `people.list`, and tool facts `artifact.publish`. A reader without `artifact.publish` gets `credential` as `{kind}` alone and no `via`. The page never re-filters.
- **Title.** `discover` as `revisions.ts` does, for the artifact title in the lede and `<title>`.
- **Names.** Facts carry `act_` IDs only. Name `actor` and every `refs.target` in one `directory(env).named(ids)` call, as `named-comments.ts` does. A name is released only with a fact the reader may already see. If an ID comes back unnamed, show it in `code` rather than throwing: a log page must not fail on one row.
- **Refusals.** Unauthenticated: redirect to `/auth/access?next=…`. `not-found` or `forbidden`: `renderNotFoundPage`, 404. `unavailable`: 503 with the page head and the alert below.
- **Headers.** `shellHeaders` (`frame-ancestors 'none'`), as Revisions sends.
- **How you get here.**
  1. In the artifact page's history popover (`artifact.ts`, the `history` card titled "App releases"), add `<a class="history-all" href="/a/{id}/activity">View activity</a>` after "View full history".
  2. In both page heads, Revisions and Activity, a segmented control comes first among the actions: `<nav class="segmented" aria-label="History"><a href="/a/{id}/revisions">Revisions</a><a href="/a/{id}/activity" aria-current="page">Activity</a></nav>`. The current page carries `aria-current="page"`. Then comes `a.secondary` "Back to artifact" with `partIcons.back`. Revisions keeps its title "Revision history".

## Layout

`renderDocument({ title: "Activity · {title}", actorLabel, head: partsCss + page CSS })`, default `column` layout.

1. `renderPageHead({ title: "Activity", lede: "Who did what on {title}, oldest first: releases, sharing, comments, the public website and tool calls. Times are UTC.", actions })`.
2. Facts grouped by UTC day. Each day is a `section.activity-day` with an `h2` holding `<time datetime="YYYY-MM-DD">` written "Thursday, November 26, 2026" (`Intl.DateTimeFormat("en", { dateStyle: "full", timeZone: "UTC" })`). Under it is `ol.list-card.event-rows`, oldest first, as the operation answers.
3. Each fact is an `li.list-row.event` with columns `2.75rem 1.5rem minmax(0, 1fr) auto`:
   - `time.event-time`: "HH:MM" in Fragment Mono, faint, with `datetime` set to the fact's `at`.
   - The actor's `.avatar`. An agent's adds `.is-agent` (rounded square).
   - `div.event-what`, with `p.event-line` holding the actor's name in weight 600, `<span class="actor-kind">Agent</span>` for an agent, `<span class="person-you">(you)</span>` for the reader, then the sentence. Below it is `p.event-how`, the credential line.
   - Optionally `span.chip.outcome`, only on tool calls.

   Below 40rem the time moves under the sentence and the outcome chip under that (mock at 390px).

4. The pager `nav.activity-pages[aria-label="Activity pages"]` (see Paging).

## What each fact reads as

`{actor}` is the name as above, and `{target}` is a named actor in weight 600. A revision is a link, `<a href="/a/{id}/revisions/{n}">revision {n}</a>`. Tool names and unknown types are `code`.

| Fact                                           | Sentence after `{actor}`                                                      |
| ---------------------------------------------- | ----------------------------------------------------------------------------- |
| `revision.published`                           | published revision {n}                                                        |
| `revision.rolled-back`                         | rolled back to revision {rollbackOf}, saved as revision {revision}            |
| `grant.set`                                    | gave {target} {Owner/Editor/Contributor/Viewer} access                        |
| `grant.removed`                                | removed {target}’s access. When the target is the actor: gave up their access |
| `comment.posted`                               | commented on revision {n}. With `inReplyTo`: replied to a comment             |
| `comment.resolved`                             | resolved a comment                                                            |
| `comment.reopened`                             | reopened a comment                                                            |
| `website.released`                             | put revision {n} on the public website                                        |
| `website.offline`                              | took the public website offline                                               |
| `artifact.deleted`                             | deleted the artifact                                                          |
| `tool.called` (+ its `tool.finished`)          | called `{tool}`, with the outcome chip                                        |
| `tool.finished` whose call is not on this page | ’s call to `{tool}` finished, with the outcome chip                           |
| any other type                                 | recorded `{type}`, a kind of activity this page doesn’t describe yet          |

- **Tool calls are one row.** On a page, a `tool.finished` is folded into the `tool.called` whose `seq` equals its `refs.call`. The row sits at the call's time. The outcome chip reads:
  - `ok`: "Done", a plain chip.
  - `tool-error`: "The tool reported an error".
  - `app-error`: "The app’s answer was unusable".
  - `unavailable`: "Execution unconfirmed". It covers a runtime that never ran the call and one that failed after app code started, so the call may have written something. The page must not suggest that a retry is safe.
  - Any outcome this page doesn't know: the raw value in `code`.

  The three problem chips add `.is-problem` (danger text and edge) and `partIcons.alert`, so the words carry the state.

- **A call without its finish.** On the last page (see Paging), a `tool.called` with no `tool.finished` gets the plain chip "No outcome recorded". The ADR reads that as an unknown outcome, never as a failure. On any earlier page it gets no chip, because its finish may be on the next page.
- **Unknown types.** The log only grows: fact types are appended, never changed, and `artifact.created` is pending. The shell's fallback covers only facts that reach it: `factsAfter` in `object/operations/stored-events.ts` runs `Fact.parse` on every stored row before `listEvents` answers, so a new fact type first needs that decoding change upstream (a host and protocol change), or the whole page fails to read. Once a type parses but this page doesn't name it, it renders through the fallback sentence, with its actor, time and credential line, and ignores its `refs`. The page's own decoding must tolerate an unknown `type`, so a newer host's fact never breaks the page.
- **Comments are not linked.** The shell has no URL for one comment yet. The revision link is the way in _(seam: a comment permalink would let "commented on" link to the thread)_.

## How the actor acted (`p.event-how`)

Show IDs only when the operation sent them. Treat `credential.id`, `credential.source` and `via` as optional everywhere, because a reader without `artifact.publish` gets the kind alone. If a later decision shows IDs to everyone, this page shows them with no change.

| `credential.kind`    | Words                     | With an ID (publisher)                                                                                |
| -------------------- | ------------------------- | ----------------------------------------------------------------------------------------------------- |
| `session`            | in a browser              | (no ID exists)                                                                                        |
| `token`              | with a token              | with token `tok_…`                                                                                    |
| `connection`         | through a connected agent | through a connected agent `con_…`                                                                     |
| `publish-credential` | with a publish credential | with a publish credential from token `tok_…`, from connected agent `con_…`, or from a browser session |
| `unknown`            | credential not recorded   | (same)                                                                                                |
| anything else        | the kind in `code`        | (same)                                                                                                |

When a row's credential ID is the same as the row above it in the same day, write the words alone, with "the same" in place of "a": "with the same token", "through the same connected agent". That keeps a burst of tool calls from repeating one long ID. When `via` is present and differs from the credential's own `con_` ID, append " via `con_…`". IDs are `code` without the wash, so they read as data and not as buttons. No ID links anywhere: the admin page is the only place that acts on a credential, and most readers can't open it.

## Paging (`after` / `next`)

`seq` is dense from 1, and `limit` counts facts scanned, visible or not (`object/operations/event-log.ts`). The page knows exactly where it stands without a total:

- **Later** (`a.secondary.is-small` "Later" + `icons.chevron`) to `?after={next}` appears when `next − after === 50`: a full scan, so more may follow.
- **Earlier** (`partIcons.back` + "Earlier") to `?after={max(0, after − 50)}` appears when `after > 0`. When it lands on 0, link to the bare `/a/{id}/activity`.
- **The note** on the left reads "Oldest first." while Later is shown. On the last page with facts it reads "That’s everything so far."
- **No counts.** There is no total and no "N of M". Hidden facts make every count wrong.

| Situation                             | Shows                                                                                                                                                                                                                                                                        |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `after = 0`, `next = 0`               | Empty state (mock `activity-empty.html`): `section.empty`, h2 "No activity yet" with the crayon underline, then "Publishes, sharing, comments, the public website and tool calls appear here as they happen. Releases from before activity was recorded are in [Revisions]." |
| events, full scan                     | the days, Earlier (if `after > 0`) and Later (mock `activity.html`)                                                                                                                                                                                                          |
| events, short scan                    | the days, Earlier (if `after > 0`), "That’s everything so far." (mock `activity-viewer.html`)                                                                                                                                                                                |
| no events, full scan                  | `.callout` with `partIcons.eye`: "Nothing here you can see: this stretch holds only activity your access doesn’t show, such as tool calls. Later activity may still follow." plus Earlier and Later (mock `activity-hidden-stretch.html`)                                    |
| no events, short scan, `next > after` | the same callout without its last sentence, and Earlier                                                                                                                                                                                                                      |
| no events, `next = after > 0`         | `.callout`: "No activity after this point yet." plus Earlier (mock `activity-caught-up.html`)                                                                                                                                                                                |
| `unavailable`                         | 503, page head, `.callout.is-error[role=alert]` "Activity couldn’t load. Reload the page in a moment." (mock `activity-unavailable.html`)                                                                                                                                    |

## Accessibility and no-JavaScript

- The page is static HTML with links only, so it needs no script.
- One `h1`, one `h2` per day, each day an `ol` of facts. Every time is a `<time datetime>`. Each sentence is a complete line of text a screen reader can read on its own ("Release bot, Agent, called assign_owner, The tool reported an error").
- The outcome and kind are words, with color only as reinforcement. The alert icon is `aria-hidden` (`partIcons`).
- The pager is a labelled `nav`, and the segmented control a labelled `nav` with `aria-current="page"`.
- Contrast inherits the tokens: faint ink for time and the credential line is the same role Connected agents uses for its meta line.

## Open decisions

1. **Where the view lives.**
   - Recommended: its own route `/a/{id}/activity`, paired with Revisions by a segmented control and reached from the history popover. A log needs a full page with paging.
   - Alternative: a second tab inside the artifact page's history popover. That keeps you on the artifact but squeezes paging and credential lines into a 22rem card and needs script for the tab.
2. **Order.**
   - Recommended: oldest first, the order `listEvents` pages in today, so the page opens on the artifact's first recorded fact. For an artifact with a long log, that is the wrong end.
   - Alternative, which needs an operation change (out of scope for this view; a host change): give `listEvents` a `before` cursor, or a head `seq`, so the page opens on the newest facts and pages backwards. If that lands, the page flips to newest first with the same rows and swaps the pager's labels.
3. **Successful tool calls.**
   - Recommended: show "Done" on an `ok` call, so a reader never wonders whether a bare "called" means unknown.
   - Alternative: no chip for `ok`, and chips only for problems and the unknown outcome. That is quieter, but "called X" then means two things.
4. **Times.**
   - Recommended: UTC with "Times are UTC." in the lede, as the revision snapshot already shows times in UTC. No script is needed.
   - Alternative: the reader's local time, which needs the shell's script, or a time zone setting.
