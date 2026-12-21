---
name: docs
description: Build, publish and run a shared block document that people write together in the page, on a Bricole host, and write or edit a published one as an agent. A document has tabs and sub-tabs of blocks (headings, lists, tables, callouts, toggles, images, files, charts, Mermaid diagrams, formulas, CSV grids, Markdown exhibits, chips), a mode that follows each person's role (viewers read, contributors suggest, editors write), live cursors, and each tab's versions from a step log in its own database. Agents read and edit it through its MCP tools; people comment and suggest through the platform. Publish one document directly or let several share an editor by pinning a base revision or following a release channel. Use when asked for a shared document, plan, notes, handbook or wiki page edited in place, to change its blocks, schema or look, or to fill or edit a document as an agent.
license: MIT
compatibility: Needs Bun 1.4.4 or later and creator access to a Bricole host. Sign in with bunx bricole login or connect over MCP. Unattended runs use an agent token.
metadata:
  template-version: "0.9.0"
---

# Docs on Bricole

The docs template is an app, not a page. Its server module (`src/server/index.ts`) keeps the document in the artifact's own database, with a log of every step written to it, and is the authority every page edits against (see "Editing together"). After every accepted write it publishes on the `doc` live channel. The page (`src/ui/`) is a React 19 and ProseMirror editor ported from Margin's reader (MIT, revision `200479f`). Everything the document means, Markdown included, lives in this folder; the platform supplies who is asking, the database, live notices and publishing.

Run every command from this folder.

## When to pick it

Pick Docs for a brief, plan, meeting notes, handbook or onboarding guide. For a short brief, send `template: "brief"` to `create_doc` and fill in the sections. Pick the board when the content is a list of items with owners and states.

The app runs no model and calls nothing outside: a request from the page waits until the person's own agent lists it.

## Rules

- **Fictional data only.** The seed in `drizzle/0001_seed.sql` is a fictional community garden. Never put a real person's or team's content in this folder, a commit or a log.
- **Never log content.** Server code logs only that something failed, never a block, a title or a request body. Publishers can read what app code logs.
- **Protect credentials.** Let the CLI manage your sign-in. Supply an agent token through `BRICOLE_TOKEN` from your secret manager only for unattended runs. Keep credentials out of URLs, commits, pages and logs.
- **The server decides every write.** The page hides Write from a Viewer, but `src/store.ts` is what refuses: a caller without `data.write`, a block that does not read under the schema, a link that is not web, mail or in-document, a tab tree deeper than one level.
- **Only `@bricole/sdk` and this folder's files.** Never import the host, the protocol, the shell or another template.

## What it needs from the platform

`template.json` declares `bindings: ["database", "live"]`. Under `requires` it names the primitives the platform lacks: file storage for app code (the `files` binding is refused, so uploads live in the document's database, see "Files and pictures"), renaming the document in the browser (the title is the artifact's title, which only a publish or a metadata call changes; the host bar shows it, and nothing in the browser renames it yet), comment reads for app code (the page never sees a comment, so it cannot warn before an edit removes words a thread hangs on), and serving `references/` over MCP: the host serves this file as the document's skill (`skills/list` on `/a/<id>/mcp`) but no supporting file, so an agent reads the references from this folder, and the tools' descriptions and each refusal's `see` name the one to read.

## What the host bar owns

The host draws a bar above the frame, outside app code. It already shows the artifact's title, Share with who has access, the comment panel, the artifact's releases (its History, `r#`) and who has it open now. The page rebuilds none of them: no title in the toolbar, no access list, no avatar row, and nothing of its own called History. What the toolbar holds is the document's own, in one quiet 2.5rem row under the host bar with no rule beneath it: on the left the Document menu (Versions, the exports, print), the open tab's title when the document has several tabs or the rail is a drawer, and whether edits are saved, as small faint text; on the right a contributor's Suggesting status, Suggestions whenever the open tab holds any, the open tab's comment button, and for editors and owners a page menu (`…`, "Page and Markdown") with the Markdown source and Page (fonts, width, language). There is no mode to choose: the mode follows the role. A viewer or share-link visitor reads (the status says Read only), a contributor always suggests (the server holds every edit of theirs to a suggestion either way), and an editor or owner always writes, so an editor makes no suggestions from the page. On a phone the labels go and the icons stay, each named for a screen reader, except Suggesting, which stays in words. Contributor wording lives where it applies: the Suggesting status tells a screen reader that a contributor's edits arrive as suggestions, the empty Suggestions panel says so, and the foot of the Document menu says what each role does here. On a phone the save status is a mark (a ring while saving, a dot for Markdown not yet saved, the danger colour offline or failed), and the Markdown source view says above its text that it saves on closing, with a Close Markdown button beside it.

The page itself is calm: the editor draws no focus frame (the caret is the focus; rings stay on controls, chips and the Markdown source), and the column is at most `--measure` of text (`--measure-wide` when Page sets Wide), centred on the window rather than on the space beside the tab rail, starting a gutter after the rail where the window is too narrow for that, and centred in its own space when a side panel is open or the rail is a drawer. The document's opening heading is its title, set larger and in Funnel Display while the heading font is the default. Chips are regular weight on a faint tint; a link to another artifact reads as a link with a small artifact mark; callouts are a faint wash of their tone; the tab rail has no divider and a soft selected tab.

A document inherits its base's listing request: the base declares `listing: {}`, and a reader allows the listing on the document itself, in the host bar above it, to turn on links to their other artifacts in the `@` menu. Until someone allows it, the menu says so, and an agent can still insert an artifact chip.

| It uses                                                                               | From                                                    |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| `env.DB`, through Drizzle's `durable-sqlite` driver                                   | the `database` binding                                  |
| `live.publish("doc", …)`, `live.subscribe` and `live.onReconnect`                     | the `live` binding                                      |
| `live.presence()`: who has the doc open, their cursors and selections                 | the `live` binding                                      |
| `viewer.kind`, `viewer.id`, `viewer.can("data.write")` and `can("artifact.publish")`  | `@bricole/sdk/server` and `/browser`                    |
| `comments.annotate()`, `enableElementPicking()`, `propose()` and `onReveal()`         | `@bricole/sdk/browser`                                  |
| `artifact.title`, and `people.list()` for names in Versions and mentions              | `@bricole/sdk/browser`                                  |
| `artifacts.list()` for the `@` menu's artifact links, once someone allows the listing | `@bricole/sdk/browser`, `listing: {}` in `bricole.json` |
| `linkTo(ref)`, where an artifact chip opens                                           | `@bricole/sdk/browser`                                  |
| `isReference(ref)`, which references a write may add to an artifact chip              | `@bricole/sdk/server`                                   |
| App’s `POST /mcp`, reached through `call_artifact_tool`                               | `"mcp": true` in `bricole.json`                         |

A Viewer and a share link's visitor read. A Contributor comments and suggests: the platform has no comment-only role and a contributor holds `data.write`, so this app makes their edits suggestions (see "Comments and suggestions"). An Editor or Owner writes and decides suggestions; the app tells them from a contributor by `artifact.publish`, the one action an editor holds and a contributor does not. A visitor's write is refused by the host before app code.

## The document format

The document is a versioned envelope: `{v, lang, textFont, headingFont, wide, tabs: [{id, title, sort, parent, blocks}]}`. Each block is ProseMirror node JSON under the schema in `src/doc/schema.ts`, and every block, list item included, carries an `id` that never changes once given. Links and, later, comments and agents' edits address a block by that id.

- **`v` is the shape.** `currentVersion` in `src/doc/document.ts` is the one this release writes. `readDocument` accepts every shape this app has written and refuses one newer than it knows. Every write goes through `headForWrite` in `src/store.ts`: a document in a newer shape (written before a rollback) refuses every write with `503` until a release that reads it is back, and one in an older shape is upgraded whole, in one transaction, before its `v` moves: its settings, every tab's title, order and parent, and every tab's blocks. Nothing else moves `v`. Each `steps` and `snapshots` row names the `v` it was written under, and history does not replay a row newer than this release reads. To change the shape, raise `currentVersion`, add an upgrade from the previous `v` to `upgrades`, give the step log and snapshots a reader for the old node JSON by their `v`, and keep `src/doc/fixtures/v1.json` and its test: that fixture must read in every later release. This release writes `v` 4. v2 added the `pending` and `instructions` blocks; v3 added `image`, `attachment`, `chart` and `diagram` blocks and the `mention`, `date`, `dropdown`, `tab_link` and `artifact_link` chips; v4 added the `suggest_insert` and `suggest_delete` marks. Each older document upgrades as it is, since every older node reads under the current schema, and the step log and snapshots read older rows with the same schema (`src/doc/fixtures/v1.json` and `v2.json` must read in every later release). A release before 0.5.0 refuses a v4 document's writes after a rollback, one before 0.4.0 a v3 document's, and one before 0.3.0 a v2 document's.
- **Stored in ten tables** (`src/schema.ts`): `document` (one row, key `doc`: `v`, `rev`, settings, who wrote last and when), `tabs` (id, title, `sort` key, `parent`, the tab's `rev`, its collab `version`, and `deleted`, the rev that deleted it), `blocks` (one row per top-level block: `id`, `tab`, `position`, `node` as JSON), `steps` (the log: one ProseMirror step per row, keyed by tab and version, with the rev, the shape `v` it was written under, the sending client, the author's act_ ID and the time) and `snapshots` (a tab's blocks every 100 steps, with the shape `v` they were written in, so a read at an old rev replays at most a short run; a tab's first snapshot, where its history starts, keeps its blocks one per row in `snapshot_blocks` when it is over 1 MiB of JSON, so any tab a write allows, up to 2,000 blocks of 64 KiB, has one; a tab that large takes no later snapshots and replays from that one). `writes` holds the id of every committed write that named one, with the rev it made; `agent_calls` holds each agent call's `opId` with its answer and a fingerprint of its arguments, by actor, so a resent call answers the same and a reused `opId` on another call is refused; `requests` holds what people asked their agent from the page, with its state; `suggestions` holds who made each suggestion, when, and what became of it. `read_rows` on `blocks` shows each block as it is stored; `blocks` is always the log's result.
- **Markdown in and out.** `src/doc/markdown.ts` reads CommonMark and GFM into blocks and writes them back. Underline, highlight and text colour round-trip as small inline HTML (`<u>`, `<mark data-color>`, `<span data-color>`; yellow, the default highlight, is written as a bare `<mark>`), callouts as GFM alerts (`> [!WARNING]`), toggles as `<details>` and the table of contents as `<!-- toc -->`; `src/doc/fixtures/every-block.md` holds one of each. Editing a tab's Markdown source keeps the id of every block whose Markdown did not change, wherever it moved, and of a changed block paired with an old one of the same type between the same unchanged neighbours, by place or by likeness, when its text (without the Markdown that gives its type, such as `- [ ] `) is alike enough; a list, quote or table alone between the same neighbours is paired by place, its items by their own text. This holds down through list items, quotes and table cells. Any other block gets a new id, so a block the source moved and changed comes back new: an id is never moved onto new content, which would carry comments and links to the wrong place. A changed block keeps what Markdown cannot hold (alignment, table width, cell colours, spans and column widths). A table that gains or loses rows or columns keeps each surviving cell's colour, alignment and paragraph ids and each column's width; its merged cells split. Every column of a table the source changed ends with one width. Until the source view closes, the toolbar says it is unsaved and leaving the page asks first.

  **Closing the source never drops anyone's text.** The source's edits are applied as steps when the view closes, merged with what others changed since it opened. Merged on their own: a block only one side changed; two sides' edits to one paragraph whose runs of characters are apart, found by a Myers diff however long the paragraph; and a reorder, in the source's order. Kept twice, as a conflict: a block both sides changed where the edits overlap (the same characters, the same attribute, a table both reshaped, a block one side moved into another container). The others' version stays in place with its id, the source's follows it under new ids, and the page selects it with a notice so the person keeps one. A block one side deleted and the other changed stays, changed, and is flagged the same way. Until the server has the source's steps, steps from others that arrive are merged the same way rather than mapped through them, and so are a page's own steps that a moved or replaced block would otherwise swallow, so typing in a block the source just moved or replaced survives on both pages (`closeSource` and `Collab.receive` in `src/ui/collab.ts`, `mergeVersions` in `src/doc/diff.ts`). Turning a block into another kind keeps its id.

## Editing together

Each tab is one ProseMirror document under `prosemirror-collab`, and the server is its authority. The page sends the steps it made against the tab's `version`; the server takes them all or none, as one new document `rev`, and refuses steps made on an older version with `409`. The page then takes what it missed, rebases its own steps over it and sends again. A tab's whole content written at once (the Markdown source view, a restore, an agent's write) becomes the smallest steps from the tab as it is. The source view and a restore rebase like typing and never erase someone's concurrent edit elsewhere in the tab; an agent's whole-tab write names the rev it read the tab at and is refused with `409` once the tab has changed since. Undo takes back only your own steps.

The page sends at most 4 MiB of steps a post (`maxStepBytes`) and 64 changes a write, in turns, cutting only between its transactions; a post over the cap is refused as `too-large` (413), and the page splits it again. One step is one row of the log, at most `maxStepJson` (64 KiB + 1 KiB): a post carrying a larger one is refused as invalid. The page cuts a paste or deletion of many blocks into steps of about a block each before it is applied, so undoing it fits too, and the server does the same with an `edit_doc` insert of many blocks. A refused rename, move or deletion of a tab that is gone by then is dropped and the rest sent; any other refusal stops that page sending: its edits stay in the editor, unsent, and the page offers the document as a Markdown download. Deleting a tab already deleted is done already. The server checks a step post once, on the tab as the whole post leaves it. A catch-up answer older than one already applied changes no tab, tab list or settings. The page names each write of tab changes with an id and, when its answer is lost, sends the same changes under the same id; the server answers a write whose id it has already committed with that write's rev and `replayed`, and changes nothing, so a retried creation never undoes a later rename and never fails on a tab deleted since. A tab deleted while its creation may have landed is deleted on the server after it. When someone deletes a tab while this page holds edits to it the server never had, the deletion stands and the page keeps the tab as it had it aside: a notice names it and offers it as a Markdown download or restored as a new tab, under the same title and block ids; until it is restored or discarded, leaving the page asks first.

`live` is at most once, so events only speed things up. After accepted steps the server publishes `{rev, tab, version, steps, client}` when it fits in 15 KiB, else `{rev}`. A page applies an event's steps when it is exactly its next rev, and otherwise, or after `onReconnect`, reads every step since the last rev it holds whole. The engine is `src/ui/collab.ts`, with no DOM; `scripts/collab.ts` runs it as two scripted pages.

| Route                      | Does                                                                                    |
| -------------------------- | --------------------------------------------------------------------------------------- |
| `GET api/doc`              | the whole document, each tab with its `version`                                         |
| `GET api/doc?at=R[&tab=T]` | the document, or one tab, as it stood at rev R                                          |
| `GET api/doc?since=R`      | what changed after rev R: per tab, blocks added or changed, ids removed, the order now  |
| `POST api/steps`           | `{tab, version, steps, client, since}`; answers the catch-up since `since`, also on 409 |
| `GET api/steps?since=R`    | every step after R, with the tabs and settings now; `more` when it stops short          |
| `POST api/doc`             | `{id?, rev?, changes}`: 1 to 64 of the changes below, all or nothing; answers `{rev}`   |
| `GET api/history?tab=T`    | the tab's writes, newest first, with author and time (`&before=R` for older)            |
| `POST api/restore`         | `{tab, rev}`: the tab holds its blocks of rev R again, as new steps                     |
| `GET api/suggestions`      | the open suggestions on record: `{id, tab, author, at, state}`                          |
| `POST api/suggestions`     | `{id, decision, version}`: accept, reject or withdraw, as server-made steps             |

| Change                                                    | Does                                                                          |
| --------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `{op: "content", tab, blocks}`                            | a new tab's first blocks, or with `rev` an existing tab's whole content       |
| `{op: "tab", id, title?, sort?, parent?}`                 | adds or changes a tab; a new tab needs a `content` too                        |
| `{op: "deleteTab", id}`                                   | deletes a tab; its sub-tabs move to the top level, and the last tab cannot go |
| `{op: "settings", lang?, textFont?, headingFont?, wide?}` | changes the document's language, fonts or width                               |

Tab and settings changes set what they name on the document as it is, last writer wins. `content` for a tab that exists replaces its blocks, as steps, only when the write names the `rev` it read the document at (as S1's writes did) and the tab has not changed since; otherwise `409`, and the writer reads again. `content` without `rev` for a tab that exists is refused with `409`. A write may name an `id` (8 to 64 letters, digits, `_` or `-`): once committed, the same id again changes nothing, not even a rename or a deletion made since, and answers `{rev, replayed: true}` with the rev it made. A write without an `id` is never taken for a replay, so a sender that may retry names one. The server refuses steps that do not apply, that break the schema, that reuse a block id anywhere in the document (nested ones included) or that leave a new or changed table that is not a rectangle of cells, with spans and column widths that fit and one width per column (a table left exactly as stored is not checked again, and a read never checks table geometry, so a document accepted once always opens and stays writable); the page drops them, shows the saved tab and says why.

**Who is here.** Every signed-in page shares where it is through `live.presence()`: the open tab and its selection, as `{tab, v, a, h}`, in the tab's confirmed coordinates at collab version `v` (its own unsent steps taken back out). Another page maps it forward through the steps confirmed since `v`, then through its own unsent ones, so a cursor stays on the same words while both sides type; a state ahead of a page waits for its steps. The host bar shows who else has it open; the text shows each page's caret, named as the host named the person, and its selection, in that person's hue. The SDK sends the latest state within the host's rate limit, so a burst of typing costs no more. Nothing is stored. A share link's visitor has no stream, so is neither seen nor sees anyone. Mapping reaches back 2,000 confirmed steps per tab; an older cursor is drawn again once its page sends a newer one, which it does whenever its version moves.

## Comments and suggestions

**Comment on selected text.** Select a passage and choose **Comment** to open the host’s composer. Editors and owners can press Alt+F10 to focus the selection toolbar, where Comment comes first. A contributor gets a Comment button beside the selection. **Ask agent** sends a separate editing request to your own agent.

**Comments are the platform's.** The shell draws the panel, posts and resolves; the page only says what can be commented on. Every block carries its id as `data-bricole-anchor` (a decoration in the editor, never stored), so a comment on words hangs on the block's id with a quote of the words, and the platform's element picker comments on a whole block, a picture, a chart, or one bar or point of a chart (`<block>~<series>~<x>`, stable when the chart is drawn again). The page itself is the tab's anchor (`tab-<id>`, the toolbar's comment button), and each suggestion's words carry its id. The open tab is in the address (`?tab=<id>`), so each tab's comments show on that tab, the panel opens a comment's tab before revealing it, and a thread whose block is gone shows as no longer on the page. Pending suggestions anchor their thread to the suggestion's id: talk on a suggestion is its own thread.

**Suggestions are the document's.** A contributor's page suggests and nothing else: there is no mode to switch, and an editor's or owner's page writes (the server makes every write of a contributor's a suggestion whatever the page sends, and agents still suggest with `suggest: true`). While suggesting the editor rewrites each edit before applying it (`src/ui/suggesting.ts`, `suggestEdit` in `src/doc/suggest.ts`): added words are inserted as `suggest_insert`, removed words are struck as `suggest_delete`, deleting your own suggested words takes them out, and typing beside your own suggestion continues it. A changed word is struck and written again whole; a few letters added to or taken from one word stay that small. A suggestion changes words inside blocks only: a new block, a block's type or attributes, formatting, pictures, files, charts and chips can't be suggested, and the page says so. When an editor writes, words typed inside someone's suggestion belong to no suggestion. A mark names only the suggestion's id; the server records its author in `suggestions` when a write first carries the id, so no page can claim someone else's.

- **A contributor only suggests.** The server checks every step post from someone without `artifact.publish`: with their own suggestions taken back, the tab after must equal the tab before (`onlySuggests`). Anything else, a plain edit, a change to someone else's suggestion, is refused `403`. Their whole-tab writes and agent edits become one suggestion; settings, tabs, restores, `create_doc` and uploads are refused. Their page always suggests: it has no mode to change, and offers no block menu, @ menu or drag handle, since a suggestion is words alone. Only editors and owners accept or reject a suggestion; its author can withdraw it.
- **Deciding is a server operation.** `POST api/suggestions` (and `decide_suggestion`) computes the steps on every tab that holds the suggestion as it is now and appends them as server-made steps in one rev, so a decision never drops words typed meanwhile and a suggestion one write made over several tabs is decided whole. An editor or owner accepts or rejects; the author withdraws. Accept is refused `409` when someone wrote inside the struck words: a deletion is cut in parts, and a part split in two means words sit inside it; then no tab changes.
- **A decision names the version it reviewed.** A suggestion's version (`suggestionVersion` in `src/doc/suggest.ts`) is a fingerprint of its inserted and struck words with the tab and block holding each, derived from the document, never stored. Its author revising it, an editor shortening what it strikes, or its block moving to another tab, changes it; words typed around it do not. An accept or reject sends the version the card showed (the page computes it from the tabs it holds; `read_doc` lists it); a mismatch is refused `409` with `current`, the suggestion as it is now: its `id`, `version` and `parts`, each tab's words as `read_doc` lists them. A card clips a long change and offers "Show all", so the words an accept covers are one click away. A withdraw needs none.
- **A restore reopens what it brings back.** Restoring a revision (or undoing an accept) that holds a suggestion decided since brings back its marks, and the server opens its record again (`reopenSuggestions` in `src/suggestions.ts`): the record keeps its author, so the card still names who suggested it, and the decision is cleared to be made again. A restore never records an unknown suggestion as the restorer's. Stripping their marks instead would have left the words with nobody's name on them.
- **Outside the editor a tab reads as before its open suggestions.** Markdown, the exports, the print stylesheet and the page's downloads leave suggested words out and keep struck ones. The Markdown source view waits until a tab's suggestions are decided.
- **Cards.** The Suggestions panel lists the open tab's suggestions from its marks, live, with who made each from `GET api/suggestions` (re-read on the `suggestions` live channel), and Accept, Reject, Withdraw and Comment. A suggestion that also changes other tabs lists each of them on its card, the tab's title and its change, since a decision covers every tab its version does; `read_doc` lists the same as `parts`.

**Sharing is the platform's.** A grant makes someone a viewer (reads), contributor (comments and suggests) or editor (writes and decides); a share link lets anyone read. Who has the document, granting and links are the host's Share above the page, or an agent's `grant_access` and `set_share_link`; the page lists none of it.

## Agents

Agents work on a published document through its own MCP tools, served by the app's `POST /mcp` (`src/server/mcp.ts`) and listed in `dist/tools.json` at build. On the host’s MCP server, call `inspect_artifact` and look under `tools.list` for each app tool’s name, description and input schema. Pass its `name` and `arguments` with the `artifact` ID to `call_artifact_tool`. On `/a/{id}/mcp`, call the app tool directly.

With a CLI sign-in or an agent token, `bunx bricole call <tool> --help` lists a platform tool’s arguments. For example, to read the document through the platform:

```sh
bunx bricole call call_artifact_tool --artifact art_… --name read_doc --arguments '{}'
```

**Files in a document:** use `call_artifact_tool` with `name: "upload_file"`. The platform’s own `upload_file` stages bytes for publishing a revision and cannot attach a file to the document.

Every write goes through the same step path as typing, as one new rev logged as a step per op, so open pages see the agent's words arrive live and a person's unsent typing elsewhere rebases over them. An edit never writes over words someone changed since the agent read them: whole blocks carry `ifHash` and `ifRev`, and characters carry the quote the agent read, found again if they moved.

| Tool                | Action       | Does                                                                                                                      |
| ------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------- |
| `read_doc`          | `data.read`  | the outline (with every instructions block), blocks in full, a search, what changed since a rev, a tab at a rev           |
| `create_doc`        | `data.write` | a skeleton in one call: a title and a pending block per section, each with its intent; names an `opId`                    |
| `edit_doc`          | `data.write` | 1 to 64 ops, all or nothing, guarded, under a required `opId` a resend replays; `suggest: true` makes them one suggestion |
| `decide_suggestion` | `data.write` | accepts or rejects a suggestion at the version read (an editor's), or withdraws it (its author's), in every tab at once   |
| `upload_file`       | `data.write` | an image, an attachment or a chart's CSV, as base64 or text, in parts when big; answers the id to cite                    |
| `export_doc`        | `data.read`  | the document as Word (every tab, base64), or one tab as Markdown, HTML or text                                            |
| `list_requests`     | `data.read`  | what the caller asked from the page                                                                                       |
| `close_request`     | `data.write` | marks an open request done or declined, with a note                                                                       |

The order of a first session: `read_doc`, read its `instructions` blocks first, `create_doc` with a skeleton, then one `edit_doc` per section to fill each pending block, so the person watches the document fill. After that, `list_requests` at the start of each session for that person.

- [references/editing.md](references/editing.md): targets, ops, guards, `$lid`, replays, content forms.
- [references/reading.md](references/reading.md): outline, view, search, since and at a rev, hashes.
- [references/requests.md](references/requests.md): `@agent` lines and the Ask agent card, and answering them.
- [references/comments.md](references/comments.md): comments and `@agent` in them, catching up, suggestions and deciding them.
- [references/blocks.md](references/blocks.md): images, attachments, charts, diagrams, formulas, CSV, Markdown and prompt blocks, and chips, as Markdown and as keyed blocks.
- [references/charts.md](references/charts.md): the chart grammar, sources, patches and what is refused.
- [references/refusals.md](references/refusals.md): every refusal code and what to do; each refusal's `see` links its section.

**Two block types serve agents.** A `pending` block (`<!-- pending: intent -->` in Markdown) holds a place an agent will fill and shows the person its intent; a write needs no guard to replace it. An `instructions` block (`> [!AGENT]`) holds what the people want agents to follow in this document; `read_doc`'s outline returns every one in full.

**Requests stay in the document.** `@agent` and what to write, on an empty line, then Enter, turns the line into a pending block and stores a request; **Ask agent** on a selection stores one with the quote and a sentence or a preset (suggest edits, shorter, longer, simpler, polish, add emoji). Requests are kept by the asker's act_ ID in the `requests` table, and only calls as that same actor list them: the person's own agent, connected through their consent, calls as them (`viewer.via` names the connection). A share link's visitor cannot ask. On a local host, an actor issued a `pat_` token reads as an agent and may ask too, so one fictional actor can play both sides. `live` announces only `{request, state}` on the `requests` channel, never their words. An agent answers in place with `edit_doc` and `answering`, which marks the request done in the same rev.

**`create_doc` never writes over people's work.** On a document still as published it replaces the starting content; once anyone has written, it is refused with `exists` unless `newTab: true`.

| Route               | Does                                                                                                                                                       |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST mcp`          | the app's MCP: `tools/list` and `tools/call`                                                                                                               |
| `GET api/requests`  | the signed-in person's own requests                                                                                                                        |
| `POST api/requests` | `{kind, text, preset?, tab, block, quote?, start?, end?, context}`: stores a request; any signed-in caller with `data.write`, never a share link's visitor |

`scripts/agent.ts <art_…> <act_…>` runs the whole path on a local host: a scripted page signs in through `/auth/dev` and follows the event stream while the agent, with `BRICOLE_TOKEN`, calls `inspect_artifact`, creates a skeleton and fills its first section; it passes when the page shows the fill, applied from the live event's steps without reading the document again.

## Files and pictures

An image, an attachment or a chart's CSV is a file of this document: people upload it from the page (the slash menu's Image and File, or paste and drop a picture), agents with `upload_file`. The host refuses the `files` binding to app code, so the bytes are rows of `file_chunks` in the document's own database, 1 MiB each, at most 10 MiB a file; `files` holds its name, type, size, a picture's size in pixels, who uploaded it and its `origin`. Measured on a local host on December 4, 2026: one row took 8 MiB and read back whole and 16 MiB failed, which matches the 8 MB row cap Durable Objects document; some Cloudflare pages say 2 MB, so 1 MiB stays under both. Not measured on a deployed host. A file never changes: new bytes are a new file, and a block cites a file by its id. A big file goes in parts: each part after the first names the file and its `offset`, the size the previous part answered; a part sent again at its own offset (its answer was lost) changes nothing, and one at any other offset is refused. An upload left unfinished for a day is dropped the next time anyone uploads; no block can cite an unfinished file, so this never touches a document or its history. `POST api/files` checks the grant before reading the body and stops reading it past 10 MiB. A write that cites a file the document does not hold, or an image citing something that is not a PNG, JPEG, GIF or WebP, is refused (`file_none`); a file already cited as an attachment is checked again when an image cites it.

A file is served as what its bytes are, read again at every request: a PNG, JPEG, GIF or WebP inline, anything else (SVG and HTML included) as a download, with `nosniff` and a sandboxing CSP, since this origin holds every reader's session. `origin` is the uploader's claim of which tool call produced the bytes, `{tool, connector?, args?}`; a chart whose rows come from a file shows it under **View data**, its provenance.

**Exports.** `GET api/export?format=docx` writes every tab into one Word file (`src/doc/docx.ts`, a stored ZIP of WordprocessingML built here, with no library): images as pictures, charts as SVG drawn by app code (with a small PNG beside each that names the chart and says to open it in Word 365 or the doc, which Word 2016 and earlier show instead, since a Worker cannot rasterize the SVG; `src/doc/placeholder.ts`), a CSV block as a table, a Markdown block rendered, a formula as its TeX and a diagram as its Mermaid source, since the Worker has no DOM to draw it. Markdown, HTML and text export one tab (`&tab=T`); HTML holds its pictures as data URLs. An export reads at most 24 MiB of files (`maxExportFileBytes` in `src/exporting.ts`): Word holds each picture once however often it is cited, HTML repeats it at every use a third larger as base64, and the CSV files its charts draw from count too. The total comes from the stored sizes, so an export over it is refused (`too-large`) before a byte is read; Markdown and text link pictures instead. The page's Export menu fetches the Word file rather than linking it, so a refusal shows its message in a notice instead of being saved as the `.docx`. `export_doc` answers the same to agents, up to 700 KiB, and refuses a file whose pictures alone pass that before building it.

| Route                   | Does                                                                      |
| ----------------------- | ------------------------------------------------------------------------- |
| `POST api/files?name=N` | the body's bytes as a new file named N, typed by `Content-Type`           |
| `GET api/files/F`       | a file's bytes: a picture inline, anything else as a download             |
| `GET api/files/F?meta`  | its description, with the `origin` its uploader claimed                   |
| `GET api/export?format` | `docx` (every tab), `markdown`, `html` or `text` (one tab), as a download |

## Versions

A tab's versions are its step log. The toolbar's Document menu opens **Versions** for the open tab (the host bar's History is the artifact's releases, a different thing): its writes gathered into sessions (one person, no pause over ten minutes), each showing the tab as it stood after it, with blocks added, changed or removed since the session before marked in colour and in words. **Restore this version** writes that version back as new steps, so it is one more version and undoable by restoring again. Versions cover each tab's blocks; titles, tab order and settings show as they are now, a known limit: a read at an old rev shows today's tab titles and hierarchy. A deleted tab keeps its log, and `GET api/doc?at=R` still shows it at a rev before its deletion. A document published before this release starts its history at its first write after the upgrade. A share link's visitor reads history without anyone's act_ ID.

One known limit of editing together: a deletion that spans text someone else is typing at the same moment removes that text too, as ProseMirror's step mapping does. Versions keep it.

## Build, cover and publish

```sh
bun run build      # dist/: the page, server/index.js, the migrations, SKILL.md
bun run cover      # renders preview.html to public/preview.png
```

For one shared document, publish this folder directly. Set `BRICOLE_URL` to the host’s HTTPS origin. Sign in once with `bunx bricole login`, leaving it running while the person approves in a browser. On another computer, follow the printed instructions to finish the sign-in. Both `bricole publish` and `bun run base` use this sign-in. An exported `BRICOLE_TOKEN` from a secret manager takes precedence for unattended runs.

```sh
bunx bricole publish --title "Field notes" --json
```

Give the person the returned `url` and keep `.bricole/artifact.json` in the project. Edit the published text in the page or with the document’s tools. To update the editor, build and run `bunx bricole publish --json` from the linked folder.

To share the editor across documents, use this published app as a **base**. Set `BASE` and `REVISION` to the publish result’s `artifact` and `revision`. Each document you create is an **instance** with its own database.

```sh
bun run base release "$BASE" "$REVISION" --channel stable
bun run base create "$BASE" --title "Survey log" --follow stable
bun run base list "$BASE"
```

Set `DOCUMENT` to the new document’s `artifact` ID. To pin it, run `bun run base move "$DOCUMENT" "$BASE" --pin "$REVISION"`. To start pinned, use `--pin "$REVISION"` in place of `--follow stable` when creating it.

A base revision reaches followers only after release. Moving a channel (`stable` by default) needs `artifact.publish` on the base. Creating a document needs a creator or admin host role and at least viewer access to the base.

- **Following** `stable`, a document moves to the channel's new revision on its first request after the release (within a minute), copies the base's bytes, applies the new migrations to its own database, then switches. A failed migration leaves it on the revision it served; its `baseState.pending` says why.
- **Pinned**, a document runs that base revision until someone publishes it again with `move`.
- **Going back exactly** is a pin: `move … --pin <n>` to a revision from the document's `base.moved` events. Its database is not rolled back; the answer lists the newer migrations under `migrations.ahead`, and the older code runs on the newer schema. `bunx bricole rollback` of a following document restores "follow stable", wherever stable points now.

`create` and `move` write a `bricole.json` holding only `base` to a temporary folder and run `bricole publish` on an empty folder; `release` runs `bricole call set_release`, and `list` runs `bricole call list_artifacts` with `base`, for the documents you own and then those shared with you, following `nextCursor` to the last page. An agent can do the same with the host's `set_release`, `create_artifact` with `{files: [], base}` and `list_artifacts` with `base`.

A document's first request provisions its database and live channel and applies every migration; `0001_seed.sql` writes the fictional starting document, which people then edit or delete, or which `create_doc` with `newTab` leaves beside a new skeleton.

The cover is a static drawing of the seed as a reader sees it, on the built stylesheet. It is the base's `preview.png`, and every document shows it until it has its own. Replacing `public/preview.png` and releasing the base changes the cover of every document on it, so do that only for the app's own cover, or in a bespoke copy.

A document's own cover is a file the instance ships at a path the base never uses, `document-preview.png`, named by `preview` in the instance's manifest. A path the base ships, `preview.png` included, is refused at publish, because the base's files win. `create` and `move` publish an empty folder, so publish the cover by hand, and again with every later `move`, which would otherwise drop it:

```sh
mkdir -p cover && cp capture.png cover/document-preview.png   # 16:10, under 1 MiB
echo '{"base": {"artifact": "art_base…", "channel": "stable"}, "preview": "document-preview.png"}' > cover.json
bunx bricole publish cover --config cover.json --artifact art_doc… --json
```

## Changing the schema

A released migration runs on every following document's database, lazily, on that document's next request, and never again: the host keeps a receipt per file, compared by name and digest. So:

- **Forward only, by appending.** Add a file and append it to `migrations` in `bricole.json`. Never edit, rename, reorder or remove an applied file: a document whose history differs refuses the move (`differs`) and stays where it was.
- **Expand, then contract.** A new table, a nullable column, a column with a constant default or an index, by `bun run generate --name <what>` after editing `src/schema.ts`. Never let drizzle-kit rebuild a table. A pinned document, or one that went back, runs older code on the newer schema, so every release must run on every later schema: nothing an older release reads is dropped or renamed.
- **Idempotent.** Write new statements as `CREATE TABLE IF NOT EXISTS`, `CREATE INDEX IF NOT EXISTS` and `INSERT OR IGNORE`, so a file that runs again, on a retried move or on a document restored from a copy of its database, changes nothing. The platform runs each file in one transaction of its own, so a file holds no `BEGIN` or `COMMIT`. The files up to `0008` are applied on existing documents and stay as they are.
- **No data after the seed**, and nothing that depends on the time a document migrates.
- **No state in module scope.** Every document on one base revision shares one loaded module, so the server code keeps nothing derived from a request, a caller or a database outside a call: no cache by user, no current document. Constants and pure helpers are fine.

A new block type is not a schema change: add it to `src/doc/schema.ts`, to Markdown in `src/doc/markdown.ts`, to the exports in `src/doc/export.ts` and to the slash menu in `src/ui/blockMenuState.ts`. Older releases refuse a document that holds it, and a pinned document runs an older release, so raise `v` when a stored document may hold it.

## Links

Relative links only (`api/doc`, never `/api/doc`): the page is also served under a pinned revision's path. A link to `#<block id>` scrolls to that block in its tab.

## Files

| Path                     | What it is                                                                 |
| ------------------------ | -------------------------------------------------------------------------- |
| `src/doc/schema.ts`      | The ProseMirror schema: every block and mark, and their checks             |
| `src/doc/document.ts`    | The versioned format, its reader and upgrades, fonts and tab order         |
| `src/doc/markdown.ts`    | Markdown in and out, and the source view's merge                           |
| `src/doc/export.ts`      | HTML and text export                                                       |
| `src/doc/docx.ts`        | Word export, written as WordprocessingML; `src/doc/zip.ts` packs it        |
| `src/doc/placeholder.ts` | The PNG Word 2016 and earlier show in place of a chart's SVG               |
| `src/doc/chart.ts`       | The chart grammar: its check, patches, rows and the SVG drawing            |
| `src/doc/exhibits.ts`    | Code blocks shown as exhibits: formula, CSV grid, Markdown, prompt         |
| `src/doc/csv.ts`         | CSV for chart sources and CSV blocks                                       |
| `src/files.ts`           | Uploaded files in chunks, how each is served                               |
| `src/exporting.ts`       | The whole document as a file, for the Export menu and `export_doc`         |
| `src/store.ts`           | The read, the step write and the change write, and catch-up                |
| `src/doc/suggest.ts`     | Suggestions: making one from an edit, accepting, rejecting, settled reads  |
| `src/suggestions.ts`     | Who may suggest and decide, and the record of who made each                |
| `src/decide.ts`          | Accepting, rejecting and withdrawing one, in every tab, at its version     |
| `src/log.ts`             | The step log: appending steps, snapshots, a tab at any rev                 |
| `src/history.ts`         | History, a read at a rev, the delta since a rev, restore                   |
| `src/doc/diff.ts`        | Whole-tab content as the smallest steps; block-by-block diff               |
| `src/schema.ts`          | The tables, for Drizzle and drizzle-kit                                    |
| `src/server/`            | The routes and Drizzle over `env.DB`                                       |
| `src/ui/`                | The page: editor, sync engine, versions, slash menu, tab rail and menus    |
| `src/agent/`             | Agent tools: reads, ops and guards, skeleton templates, refusals           |
| `src/server/mcp.ts`      | The app's MCP answer; `src/server/tools.ts` lists the tools                |
| `references/`            | How to edit, read, answer requests and read a refusal, for agents          |
| `src/ui/presence.ts`     | Presence: the shared cursor, its mapping across steps, who is here         |
| `src/ui/cursors.ts`      | Others' carets and selections drawn in the open tab                        |
| `scripts/collab.ts`      | Two scripted pages editing one published document at once, on a local host |
| `scripts/presence.ts`    | Two scripted pages seeing each other's cursor through the host's relay     |
| `scripts/enter.ts`       | A scripted page's sign-in on a local host, for both scripts above          |
| `scripts/agent.ts`       | An agent filling a skeleton through the host while a scripted page watches |
| `scripts/base.ts`        | Release the base, create, move and list the documents on it                |
| `drizzle/`               | The migrations: the tables, the fictional seed, then the step log          |
| `preview.html`           | The cover's page                                                           |
