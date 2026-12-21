---
name: board
description: Build, publish and run a team board on a Bricole host. The board is a server app with its own SQLite database, live updates and two MCP tools. It lists the items of one team effort, such as a release rollout. Each item has an owner the board is shared with, a status (todo, in-progress, blocked, done) and an optional note, and takes comments on its row. A long-running agent keeps the board current through read_items and upsert_items. Use when asked for a rollout, release, launch, migration or status board that people comment on and an agent updates, to change its code or schema, to seed it with a fictional rollout, or to read or update a board's items.
license: MIT
compatibility: Needs Bun 1.4.4 or later and creator access to a Bricole host. Sign in with bunx bricole login or connect over MCP. Unattended runs use an agent token.
metadata:
  template-version: "0.1.0"
---

# Team board on Bricole

The board is an app, not a page. Its server module (`src/server/index.ts`) keeps items in the artifact's own database. It answers the page's routes and its own `POST /mcp`, and after every write it sends a notice on the `items` channel. The page (`src/browser/`) shows every item in one table, grouped by status, with a filter. The platform supplies who is asking, the people list, comments and the event stream. Everything about items lives here, in this folder.

Run every command from this folder.

## When to pick it

Pick the board when people need to see, at a glance, who owns each piece of one effort and where it stands, and an agent does part of the updating: a release rollout, a launch checklist, an incident follow-up, a migration. A teammate comments on a row ("this is blocked on finance"), and the agent reads the comment and the row, then moves the item or rewrites its note.

Use `docs` for briefs and shared writing. Pick something else when items need dates, dependencies or more than four states (copy the board and change `statuses` in `src/items.ts`, or start from the starter), or when nobody but one person will read it.

## Rules

- **Fictional data only.** Seed and test with the items in `seed/rollout.json`, or others you make up. Never put a real team's plans, people or incidents in this folder, a commit or a log.
- **Never log personal data.** Item titles, notes and people's names are personal. Server code logs only that something failed, never an item, a name or a request body. The platform keeps what app code logs, and publishers can read it.
- **Protect credentials.** Let the CLI manage your sign-in. Supply an agent token through `BRICOLE_TOKEN` from your secret manager only for unattended runs. Keep credentials out of URLs, commits, pages and logs.
- **No secrets and no outbound network.** A bundle is readable by everyone who can publish, and is kept forever. App code cannot call outside services. The board needs neither.
- **The server decides every write.** The page hides what the viewer cannot do, but `src/items.ts` is what refuses. Keep both in step when you change a rule.

## What it needs from the platform

`template.json` declares `bindings: ["database", "live"]` and `mcp: true`. Under `requires` it names one primitive the platform lacks: a server-side read of the artifact's people. Without it the server cannot check that an owner is a person on the board (see "Owners are people").

| It uses                                                                       | From                                                           |
| ----------------------------------------------------------------------------- | -------------------------------------------------------------- |
| `env.DB`, through Drizzle's `durable-sqlite` driver                           | the `database` binding                                         |
| `live.publish("items", …)` and `live.subscribe`                               | the `live` binding                                             |
| `viewer.kind`, `viewer.id` and `viewer.can(…)`, on the server and in the page | `@bricole/sdk/server`, `@bricole/sdk/browser`                  |
| `people.list()` for owner names and the owner picker                          | `@bricole/sdk/browser`                                         |
| `comments.propose`, `annotate` and `onReveal`                                 | `@bricole/sdk/browser` and the shell                           |
| `read_items` and `upsert_items` at `/a/{id}/mcp`                              | the platform's per-artifact MCP, from the build-time tool list |

## Who may do what

Two meanings of "owner" meet here. An item's **owner** is the person in its `owner` field, the one doing it. The board's **Owner** is a role on the artifact (`data.writeAll`). This file says "item owner" and "the board's Owners" to keep them apart.

| Action the caller holds              | Read | Add an item | Change its title, note, owner | Move an item's status                                         |
| ------------------------------------ | ---- | ----------- | ----------------------------- | ------------------------------------------------------------- |
| `data.read` (Viewer)                 | yes  | no          | no                            | no                                                            |
| `data.read` (a share link's visitor) | yes  | no          | no                            | no                                                            |
| `data.write` (Contributor, Editor)   | yes  | yes         | the ones they added           | the ones they own; the ones they added while nobody owns them |
| `data.writeAll` (the board's Owner)  | yes  | yes         | any                           | any                                                           |

Someone who opened the board from a share link is anonymous: `viewer.kind` is `"anonymous"`, with no `id` or `label`. The page shows them the board read only, with no add form, comment buttons or names, and the server refuses them any write before it reads the caller's ID.

An agent is an actor like a person. The agent that seeds and refreshes the board is the `createdBy` of its items, so it may change their title, note and owner at any time.

**Whoever does the work says where it stands.** As the tracker's assignee alone ticked a chore, once an item has an owner only that owner, or the board's Owners, move its status, on the page and through `upsert_items` alike. Its creator moves it only while nobody owns it. So a Contributor agent keeps unowned items current and reports on owned ones in their notes; to let it move every item, give it the Owner role. Resending an item's current status is not a move.

**Changing an item includes reassigning it.** Whoever added an item decides who owns it, even after it was given to someone else. The item owner moves its status on the page and changes nothing else. So a Contributor who did not add an item, its owner included, cannot take it over. To change any of this, change `mayChange` or `mayMove` in `src/items.ts` and their tests together.

**Owners are people.** An item's owner is a person the board is shared with, never an agent. The page offers only people above Viewer, because a Viewer could not move the item, and an agent picks a person's `act_` ID from the platform's `list_artifact_members`. The server refuses an agent that names itself owner. It cannot refuse other outside or agent IDs, because server code has no people list (the missing primitive under `requires`); such an ID shows as "No longer shared", and only the board's Owners can move that item.

## Keeping the board current, as an agent

With a CLI sign-in or an agent token, every platform tool named here runs as `bunx bricole call <tool>`, and `bunx bricole call <tool> --help` lists its arguments; the board's own tools go through `call_artifact_tool`, as `bunx bricole call call_artifact_tool --name read_items --arguments '{}'` from the linked folder.

1. `read_items` with no arguments, following `nextCursor` until it is absent. Keep each item's `key`: it is the item's stable id.
2. Read the board's open comments with the platform's `list_comments`. A row comment's target has `part.entity` set to the item's `key`, and its `label` is the item's title.
3. Decide what changed, then send one `upsert_items` with only those items: `{items: [{key, title, status?, owner?, note?}]}`. Send `title` every time; an update changes only the other fields you send. Send `status` only for items you may move (see "Who may do what"): one refused item refuses the whole call.
4. Answer or resolve the comment you acted on, so the person who asked sees it was done.

Every write sends a live notice, so every open page redraws within a moment. Run the loop as often as the effort needs; a call that changes nothing still costs a write, so skip `upsert_items` when nothing changed.

## Build

```sh
bun run build
```

This writes `dist/`, the folder you publish:

- the page: `index.html`, `app.js`, `style.css`;
- the server module: `server/index.js`, one ES module with Drizzle bundled in;
- the migrations listed in `bricole.json`;
- `tools.json`, the build-time tool list.

The build makes the tool list itself. It calls the built module's own `tools/list` with no bindings and no caller, and turns each tool's `_meta["bricole/action"]` into its `action`. So `tools/list` in `src/server/mcp.ts` must never read the database or the request's identity. Keep `src/server/tools.ts` static.

`bricole.json`, at this folder's root, is the publish CLI's input: `entry`, `server`, `bindings`, the ordered `migrations` (paths inside `dist/`), `mcp`, and the path of the `tools` list. The CLI reads the tool list into the manifest instead of publishing it as a file. The host never reads `bricole.json`. Its `$schema` line lets an editor complete and check the file against the schema in the installed `bricole`, and `bunx bricole publish --help` lists every field.

## Cover

`preview.png` is the cover: the picture people see for this board on their grid of artifacts. `bricole.json` names it as `"preview"`, and the build copies it into `dist/`. The one here is a default: `preview.html` draws the page for `seed/rollout.json`, with fictional owners, on the page's own stylesheet, and `bun run cover` renders it with a Chrome on this machine (set `CHROME` to its binary if it is elsewhere). Once the board holds its real items, replace the cover with a screenshot of the published board, with fictional data or the user's own, never private data from anywhere else. Keep it 16:10 (the default is 1200×750), PNG, JPEG or WebP, and under 1 MiB, then build and publish again. A JPEG or WebP keeps its own extension: change the `"preview"` key to match.

## Publish

Use `bricole`, the publish CLI, a devDependency of this template. It reads `./bricole.json`, lists every file under `dist/` and computes their digests. Then it runs the whole loop:

1. It creates the artifact if there is none.
2. It publishes the manifest.
3. It uploads the files the host lacks, by digest.
4. It publishes again.

The host comes from `BRICOLE_URL` in the environment. A person signs in once with `bunx bricole login`, which keeps running until they allow it in a browser, so start it in the background and pass its address on; from a browser on another computer, it says where to hand back the address that browser ends on. A run with no person to sign in, such as CI, uses an agent token from `BRICOLE_TOKEN` instead; never pass the token on the command line.

```sh
bun run build
bunx bricole publish --title "Checkout rollout" --json   # the first time; links this folder
bunx bricole publish --json                              # every later time
bunx bricole rollback 3 --json                           # back to revision 3's code
```

The first publish of a fresh build provisions `database` and `live`, applies every migration, and registers the two tools. Nothing is configured by hand. The JSON answer names the revision, `migrations.applied` and, after a rollback, `migrations.ahead`.

- **`409 stale-revision`** means someone else published first. Read the head and publish again on top of it.
- **`422 migration-failed`** names the file and why it failed. The files before it stay applied, and the failed file is not. The runner stops at the failed file, so a migration appended after it would never run. Keep the applied prefix as it is. Fix the failed file in place, or replace it with a corrected one at the same position, since it never applied. Then run `bun run generate` again if you changed `src/schema.ts`, and rebuild and publish. Never edit or remove a file that did apply.
- **`422 tools-invalid`** lists each tool's problem. Fix `src/server/tools.ts` and build again.

**Rollback** republishes an earlier revision's manifest unchanged. The code goes back; the data does not. That is why every schema change is expand and contract.

## Changing the schema: expand, then contract

The platform applies the SQL files that `bricole.json` lists, in that order, once each, and keeps a protected history of them. Rollback restores code, never data. So at any moment, older code may run against a newer schema. Every change is written so that it can.

1. **Edit `src/schema.ts`,** then run `bun run generate --name <what-it-adds>`. drizzle-kit writes `drizzle/NNNN_<name>.sql` and records it in `drizzle/meta/_journal.json`.
2. **Read the SQL before you list it.** Expand steps only:
   - a new table;
   - a new nullable column;
   - a new column with a constant default;
   - a new index.
     Code ignores columns it does not know.
3. **Append the file to `migrations` in `bricole.json`.** `src/migrations.test.ts` fails until the list matches the journal's order.
4. **Build, publish, and ship the code that uses the new shape.**
5. **Contract later.** Drop or rename the old column or table in a later revision, after no revision anyone might roll back to still reads it.

For example, a due date is `due: text("due")` in `src/schema.ts`: one nullable column, `ALTER TABLE \`items\` ADD \`due\` text;`, then the code that reads and writes it.

**Statuses are checked in code, not in SQL.** `statuses` in `src/items.ts` is the closed set, and the column is plain text. Adding a status is a code change: add it to `statuses`, give it a label and a mark in `src/browser/main.ts` and a colour in `style.css`. Older code reads a status it does not know as `todo`. A `CHECK` constraint would make the same change a table rebuild, which the next paragraph forbids.

**Never let drizzle-kit rebuild a table.** Changing a column's type, dropping a `NOT NULL`, or changing a key makes drizzle-kit write a rebuild:

- `PRAGMA foreign_keys=OFF`;
- a copy into `__new_<table>`;
- `DROP TABLE` of the old table, and a rename.

On this runtime that pragma has no effect. A rebuild of a table with `ON DELETE CASCADE` children silently deleted those children in the platform's own spike. The platform's runner now counts rows before and after each file, and refuses one that loses rows. Write the change as expand and contract instead: add a new column, write both columns from code, then drop the old one in a later revision. `src/migrations.test.ts` refuses a listed file that contains `__new_`.

**Foreign keys** use the default `NO ACTION`, never `ON DELETE CASCADE`. A file that would orphan a row then fails the key check instead of deleting it.

**No data in migrations.** Seed and backfill go through the board's own tools, never through SQL. A migration holds no `BEGIN`, `COMMIT` or `SAVEPOINT`, because the platform owns the transaction.

## Links and cookies

- **Relative links only:** `app.js`, `api/items`, `?status=blocked`, never `/app.js` or a full URL. The page is also served under a pinned revision's path (`/__bricole/revisions/<n>/`). A relative link keeps working there, and on whichever origin the host serves the app from.
- **Views are query strings,** so every view is the one `index.html`. The filter is `?status=<status>`. A comment's `path` records the view it was made on, `/` or `/?status=<status>`; `onReveal` opens that view, and shows every item if that view no longer holds the commented row.
- **Cookies are named `__Host-app_…`, set with `Secure` and `Path=/` and no `Domain`.** These are the only cookies the host forwards to the server and passes back. The board sets none. Server code receives only the request headers on the platform's allowlist and the `bricole-*` identity headers, so it relies on no other header.

## Seed a fictional rollout

Seed only when asked, after the first publish, through the board's own tool, never through a migration. Call `inspect_artifact` on the board and check that `upsert_items` appears in `tools.list`. On the host’s MCP server, use `call_artifact_tool` with the board’s `artifact` ID, `name: "upsert_items"` and the contents of `seed/rollout.json` as `arguments`. If connected directly to `/a/{id}/mcp`, call `upsert_items` with the same contents. The file holds nine items for a fictional checkout rollout:

```json
{
  "items": [
    {
      "key": "freeze-branch",
      "title": "Cut the release branch and freeze merges",
      "status": "done"
    },
    { "key": "tax-rounding", "title": "Fix rounding on tax lines", "status": "blocked" }
  ]
}
```

- The seed has no owners, because `act_` IDs belong to one host. To assign, read the platform's `list_artifact_members` on the board and call `upsert_items` again with `owner` set on the items you mean, or let people pick an owner on the page when they add an item.
- An update changes only the fields you send, so a second seed resets the seeded statuses and notes but never clears an owner someone set.
- Your agent becomes each item's `createdBy`, so only you and the board's Owners can change or reassign those items later. Their item owners move them on the page.

## The tools

Both are in `src/server/tools.ts`. The platform lists a tool only to callers who hold its action, and it refuses a call that lacks the action. Then the board checks the caller again itself.

| Tool           | Action       | Input                                                                                                 | Answer                                                                                                                 |
| -------------- | ------------ | ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `read_items`   | `data.read`  | `{status?, cursor?}`: one status, or nothing for every item; `cursor` is the last page's `nextCursor` | `{items: [{key, title, owner, status, note, createdBy, createdAt, updatedAt}], nextCursor?}`, at most 200 items a page |
| `upsert_items` | `data.write` | `{items: [{key, title, owner?, status?, note?}]}`, 1 to 100                                           | `{saved: [key]}`, all or nothing. An update changes only the fields sent                                               |

A Viewer's `tools/list` shows only `read_items`. `proof.tool` in `template.json` names `read_items`, which `bun run proof` calls.

## Live updates and comments

- **Live.** After a move or an upsert, the server publishes `{changed: [key]}` on `items`. Every open page refetches through `api/items`, and the changed rows flash once. It refetches too when a dropped stream comes back (`live.onReconnect`), because notices sent meanwhile are lost. The event is a wake-up call, not data: a page never draws from it. The page also listens on `bricole` for `published`, and offers a reload.
- **Who else is here.** `live.presence({ onPeer, onLeave })` returns `{ set(state), peers(), stop() }` for an app that shows who has the page open. It is not used here. The state is a small JSON value: its whole frame must fit in 2 KiB, or `set` throws `invalid-request`. Peers are per page, keyed by `connection`, so one person's two tabs are two peers. A page that never calls `set` is not seen, so call `set({})` first, even when only listing the others. `stop()` ends your handlers and the 15-second re-send; others keep your last state until your stream closes, or until 90 seconds pass without a send once they have seen your page re-send. A tab the browser freezes for longer can drop and come back as a new peer. Nothing is stored or replayed.
- **Comments.** Each item's row carries `data-bricole-entity="<key>"` and `data-bricole-label="<title>"`. Its comment button calls `comments.propose({path, part: {entity: key}, label: title})`, with the current view's path. `annotate()` lets a reader comment on a passage of an item's note. An agent reads an entity comment's `label`, then the item's current state through `read_items`, with `part.entity` as the key.

## Files

| Path                            | What it is                                                                |
| ------------------------------- | ------------------------------------------------------------------------- |
| `src/schema.ts`                 | The table, for Drizzle and drizzle-kit                                    |
| `src/items.ts`                  | The rules: statuses, parsing, who may change or move, the queries         |
| `src/server/index.ts`           | Routes: `GET`/`POST api/items`, `POST api/items/{key}/status`, `POST mcp` |
| `src/server/mcp.ts`, `tools.ts` | The MCP handler and the static tool list                                  |
| `src/server/db.ts`              | Drizzle over `env.DB`, narrowed to `sql` and `transactionSync`            |
| `src/browser/`                  | The page: `index.html`, `main.ts`, `style.css`                            |
| `drizzle/`                      | drizzle-kit's SQL and journal; `bricole.json` lists the SQL in order      |
| `scripts/build.ts`              | `bun run build`                                                           |
| `scripts/cover.ts`              | `bun run cover`: renders `preview.html` to `preview.png`                  |
| `preview.png`, `preview.html`   | The default cover and the page it is drawn from                           |
| `seed/rollout.json`             | A fictional release rollout to seed through `upsert_items`                |
