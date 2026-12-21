# App starter: reference

[SKILL.md](SKILL.md) is the path from a copy to a published app. This page holds the rest: how the pieces fit, schema changes, links and cookies, shadcn components, live updates and comments, the `pat_` path, rollback, and every file. Run every command from the app's folder unless a step says otherwise.

## The stack

| Layer          | What                                                                   | Where                                                         |
| -------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------- |
| Page           | React 19, built by Vite 8                                              | `index.html`, `src/main.tsx`                                  |
| Views          | TanStack Router, one route whose views are search parameters           | `src/router.tsx`, `src/search.ts`                             |
| Server state   | TanStack Query: one query per server route, invalidated on live events | `src/todos-page.tsx`                                          |
| Components     | shadcn/ui (`base-nova` style, Base UI primitives), Tailwind v4         | `src/components/ui/`, `src/index.css`, `components.json`      |
| Server module  | A plain `fetch` router, bundled by Bun into one ES module              | `src/server/index.ts`                                         |
| Database       | Drizzle on `env.DB` (`durable-sqlite`); drizzle-kit writes the SQL     | `src/schema.ts`, `drizzle/`                                   |
| Tools          | A stateless MCP handler and one table of tools with their handlers     | `src/server/mcp.ts`, `src/server/tools.ts`                    |
| Identity, live | `@bricole/sdk/browser` and `@bricole/sdk/server`                       | `connect()` in `src/main.tsx`, `bricole()` in the server code |

There is no local dev server. The page needs the shell around it (`connect()`), so you see it by publishing to a host, a local one included (see "See the page locally").

## What it needs from the platform

`template.json` declares `bindings: ["database", "live"]` and `mcp: true`. It needs nothing under `requires`: everything it uses is a platform primitive today.

| It uses                                                                       | From                                                           |
| ----------------------------------------------------------------------------- | -------------------------------------------------------------- |
| `env.DB`, through Drizzle's `durable-sqlite` driver                           | the `database` binding                                         |
| `live.publish("todos", …)` and `live.subscribe`                               | the `live` binding                                             |
| `viewer.kind`, `viewer.id` and `viewer.can(…)`, on the server and in the page | `@bricole/sdk/server`, `@bricole/sdk/browser`                  |
| `people.list()` to name who added or ticked a todo                            | `@bricole/sdk/browser`                                         |
| `comments.propose`, `annotate` and `onReveal`                                 | `@bricole/sdk/browser` and the shell                           |
| `read_todos` and `save_todos` at `/a/{id}/mcp`                                | the platform's per-artifact MCP, from the build-time tool list |

## Who may do what

| What the caller holds                | Read todos | Add or rename | Tick |
| ------------------------------------ | ---------- | ------------- | ---- |
| `data.read` (Viewer)                 | yes        | no            | no   |
| `data.read` (a share link's visitor) | yes        | no            | no   |
| `data.write` (Contributor, Editor)   | yes        | yes           | yes  |
| `data.writeAll` (Owner)              | yes        | yes           | yes  |

That is the example's one rule, `mayWrite` in `src/todos.ts`, and `src/todos.test.ts` holds it. Someone who opened the app from a share link is anonymous: `viewer.kind` is `"anonymous"`, with no `id` or `label`, so code reads `viewer.id` only after ruling that out. `mayWrite` refuses them, and the page names nobody to them. An agent is an actor like a person. The platform also refuses a tool call whose action the caller lacks, before the app sees it. The app checks again because its page routes reach it directly.

## Build

`bun run build` runs `vite build`, then `scripts/build.ts`, and writes `dist/`, the folder you publish:

- the page: `index.html` and `assets/` (hashed JS, CSS and the Geist font files), with relative URLs;
- the server module: `server/index.js`, one ES module with Drizzle and the SDK bundled in;
- the migrations listed in `bricole.json`;
- `tools.json`, the build-time tool list.

The build makes the tool list itself. It calls the built module's own `tools/list` with no bindings and no caller, and turns each tool's `_meta["bricole/action"]` into its `action`. So `tools/list` must never read the database or the request's identity: everything in a tool's entry but `run` stays static.

`bricole.json` is the publish CLI's input: `entry`, `server`, `bindings`, the ordered `migrations` (paths inside `dist/`), `mcp`, the path of the `tools` list, and `listing` when the page lists other artifacts (see [Read other artifacts from the page](#read-other-artifacts-from-the-page)). The CLI reads the tool list into the manifest instead of publishing it as a file. The host never reads `bricole.json`. Its `$schema` line lets an editor complete and check the file against the schema in the installed `bricole`, and `bunx bricole publish --help` lists every field.

## Publish

The `@bricole/cli` devDependency provides the `bricole` command. It reads `./bricole.json`, lists the files under `dist/` and computes their digests. For a server app it then follows these steps.

1. It creates the artifact if there is none.
2. It publishes the manifest.
3. It uploads the files the host lacks, by digest.
4. It publishes again.

The host always comes from `BRICOLE_URL`. SKILL.md covers the connected path, with a short-lived credential per push. Its details:

- **The credential answer** contains `credential`, `expiresAt`, `artifact` and `revision`. It grants upload and publish access only for that artifact at that revision. When creating one, supply `create_artifact` with a title and a fresh UUID as `requestKey`. Retry a lost response with the same key to avoid creating a duplicate.
- **Mint again for every push.** The credential expires after 15 minutes by default. Check `expiresAt` for this host. A publish makes the credential stale (`409 stale-revision`). Files the host already has stay in place.
- **Keep the credential private.** Hand it directly to the CLI through stdin. If the MCP client needs an intermediate file, follow the [temporary file procedure](SKILL.md#alternative-for-a-connected-mcp-session). Never paste the response into chat, logs or a command.
- **The CLI refuses `--credential-stdin` from a terminal.** Pipe the answer in or redirect it from that file, unchanged and on one line.

### Publish with a `pat_` token

With a service-agent token (`pat_…`), export it as `BRICOLE_TOKEN` in your shell, never on the command line or in the project's `.env`: Bun loads `.env` on its own, so the CLI refuses a token it finds there.

```sh
bun run build
bunx bricole publish --title "Errands" --json   # the first time; links this folder
bunx bricole publish --json                     # every later time
bunx bricole rollback 3 --json                  # back to revision 3's code
```

With a CLI sign-in or an agent token, every platform tool named on these pages runs as `bunx bricole call <tool>`, and `bunx bricole call <tool> --help` lists its arguments; the app's own tools go through `call_artifact_tool`, as `bunx bricole call call_artifact_tool --name save_todos --arguments "$(cat seed/todos.json)"` from the linked folder.

### What a publish does and answers

The first publish of a fresh build provisions `database` and `live`, applies every migration, and registers the tools. Nothing is configured by hand. The JSON answer names the artifact, the revision and `migrations.applied`. After a rollback it also names `migrations.ahead`.

- **`newer-revision`** means the folder’s link predates the current revision. Review the new head and reconcile changes before rebuilding. To replace the revision you reviewed, run `bunx bricole publish --replace <revision> --json` with that number. If the head has moved again, the command stops.
- **`409 stale-revision`** means the head changed after the CLI read it or after your credential was minted. Check `read_artifact`, reconcile the new revision and rebuild. Mint a new credential if using MCP.
- **`422 migration-failed`** names the file and why it failed. The files before it stay applied, and the failed file is not. Fix the failed file in place, or replace it at the same position, since it never applied. Never edit or remove a file that did apply.
- **`422 tools-invalid`** lists each tool's problem. Fix `src/server/tools.ts` and build again.

### Rollback

Rollback republishes an earlier revision's manifest unchanged. The code goes back; the data does not. That is why every schema change is expand and contract.

- **Connected:** read the earlier revision with `read_revision` and send its manifest unchanged with the `publish_revision` tool.
- **With a CLI sign-in or an agent token:** `bunx bricole rollback 3 --json`.

### See the page locally

Run `bun run dev --local-protocol https` at the repository root. Set `BRICOLE_URL=https://localhost:8787` for the admin and publish commands and follow the local certificate notes in the Bricole repository's `wiki/development.md`. Issue a token with `bun run admin actor add <label> --can-create`, then `bun run admin token <act_…>`. The page shows the artifact's title, not `index.html`'s `<title>`.

## Change the schema: expand, then contract

The platform applies the SQL files that `bricole.json` lists, in that order, once each. Rollback restores code, never data. So at any moment, older code may run against a newer schema. Write every change so that it can.

1. **Edit `src/schema.ts`,** then run `bun run generate --name <what>`, where the name says what changed (`add-due-date`). drizzle-kit writes `drizzle/NNNN_<what>.sql` and records it in `drizzle/meta/_journal.json`. Without `--name` it picks a random name.
2. **Read the SQL before you list it.** Use expand steps only:
   - a new table;
   - a new nullable column;
   - a new column with a constant default;
   - a new index.
3. **Append the file to `migrations` in `bricole.json`.** `src/migrations.test.ts` fails until the list matches the journal's order.
4. **Build, publish, and ship the code that uses the new shape.**
5. **Contract later.** Drop or rename the old column in a later revision, once no revision anyone might roll back to still reads it.

**Never let drizzle-kit rebuild a table.** Changing a column's type, dropping a `NOT NULL` or changing a key makes drizzle-kit write a rebuild: a copy into `__new_<table>`, a `DROP TABLE` and a rename. The platform refuses a file that loses rows, and `src/migrations.test.ts` refuses a listed file that contains `__new_`. Add a new column instead, write both columns from code, and drop the old one later.

**Foreign keys** use the default `NO ACTION`, never `ON DELETE CASCADE`. **No data in migrations:** seed and backfill go through the app's own tools. A migration holds no `BEGIN`, `COMMIT` or `SAVEPOINT`, because the platform owns the transaction.

## Remove the example from a published app

A fresh copy has never been published, so SKILL.md deletes the example outright. Once an artifact has been published with the example, removing it is a schema change like any other: expand, then contract. The `todos` table holds what people saved, and dropping it deletes that for good.

1. **Replace the code, keep the table (expand).** Do everything in SKILL.md's "Replace the example" except its schema step: add your own tables to `src/schema.ts`, run `bun run generate --name <what>` and list the new file in `bricole.json`, but **leave the `todos` table in `src/schema.ts`,** unused, so drizzle-kit writes no drop, and keep `drizzle/` and every listed file. Build and publish. A rollback to an earlier revision still finds its table and its rows.
2. **Drop the table later (contract), and only to delete its rows.** Wait until no revision anyone might roll back to reads `todos`, and until someone has kept what they need from it (`read_rows` on `todos` reads it out). Then remove the table from `src/schema.ts`, run `bun run generate --name drop-todos`, read the `DROP TABLE` and list it. **This deletes every todo, permanently.** The platform's row check covers only tables that still exist, so nothing refuses it, and a rollback to a revision that reads `todos` fails after it.

**Keep** when you replace the example: `src/main.tsx`, `src/api.ts`, `src/schema.ts` (with its `Database` type, which `src/server/db.ts` uses), `src/server/context.ts`, `src/server/mcp.ts`, `src/server/db.ts`, `src/components/ui/`, `scripts/build.ts` and `src/migrations.test.ts`.

## Write a tool

A tool is one entry in `tools` in `src/server/tools.ts`. `src/server/mcp.ts` lists every entry and dispatches a call by name, so a name not in the table is refused.

- **`name`, `title`, `description`, `inputSchema`:** what `tools/list` shows.
- **`_meta["bricole/action"]`:** `data.read` for a tool that reads the app's records, `data.write` for a write. `artifact.*` actions are for the published artifact itself, not for what the app stores. The platform lists a tool only to callers who hold its action, and refuses a call that lacks it.
- **`run(ctx, args)`:** parse the arguments yourself, check `ctx.caller` with the same rule the page's route uses, and return `{ok: true, value}` or `{ok: false, message}`. After a write, `await ctx.notify(channel, keys)` so open pages refetch. `ctx.db` is Drizzle over the artifact's database. `src/server/context.ts` builds `ctx` for the routes and the tools alike.

Then build and publish. The build regenerates `dist/tools.json` from `tools/list`, and the publish registers it. Add the name to `tools` in `template.json` if you keep one.

The example's tools:

| Tool         | Action       | Input                                     | Answer                                                                                      |
| ------------ | ------------ | ----------------------------------------- | ------------------------------------------------------------------------------------------- |
| `read_todos` | `data.read`  | `{cursor?}`, the last page's `nextCursor` | `{todos: [{key, title, done, doneBy, doneAt, createdBy}], nextCursor?}`, at most 200 a page |
| `save_todos` | `data.write` | `{todos: [{key, title}]}`, 1 to 100       | `{saved: [key]}`, all or nothing. A saved key keeps its tick and takes the new title        |

A Viewer's `tools/list` shows only `read_todos`. `proof.tool` in `template.json` names `read_todos`, which `bun run proof` calls.

## Read other artifacts from the page

A page can call another artifact's read tool as the person viewing it. The shell makes the call with that person's session and grants.

- **Opt a tool in, on the artifact that serves it:** add `"bricole/pages": true` to the tool's `_meta`. Only a read tool (`data.read`, or `artifact.read` in a registry published before it) may set it; publish refuses it on a write with `422 tools-invalid`. Other `_meta` keys outside `bricole/`, at most 1 KiB, are listed as sent in `tools/list` and `inspect_artifact`, so a page can tell which tools speak a contract it knows.
- **Ask to list, on the page that lists:** add `"listing": { "property": ["project=apollo"] }` to its `bricole.json` to list only the viewer's artifacts tagged `project=apollo`, as a project home would. `"listing": {}` or `"property": []` asks for everything the viewer can open, as an intranet home would. Filters are `key`, `!key` or `key=value`, at most 20 and 2 KiB of JSON. This is only a request. The viewer allows it with **Allow** in the band above the page. An admin also gets **Allow for everyone** there, or in More once they have allowed it for themselves, or calls `PUT /api/host/listing-grants/{id}`. Until then the listing is refused. Consent covers the scope it was given for: a publish that asks for another scope still succeeds, but its listings are refused until someone allows the new one. **Stop allowing** in More and **Revoke** in Settings remove only the viewer's own grant. A host-wide grant for the same scope still applies, and only an admin can revoke it.
- **Call it, from the page of another artifact:** `const bricole = await connect()`, then `await bricole.artifacts.list({ property })` for `[{id, title, preview?}]` and `await bricole.tools.call(id, "read_todos", {})` for `{content, structuredContent?, revision}`. `property` is optional and can only narrow what was allowed: `list({ property: ["status=open"] })` lists the allowed artifacts that are also open. The page itself is never listed.
- **Failures:** a call rejects with a `BricoleError`. Its `code` is `forbidden` for a tool that did not opt in, or for a listing nobody has allowed yet. It is `not-found` for an artifact the viewer cannot open or an unknown tool, `tool-error` when the tool answered an error, and `disconnected` outside a shell. Show a refused listing as an empty state, not an error:

  ```ts
  import { BricoleError } from "@bricole/sdk/browser";

  try {
    showArtifacts(await bricole.artifacts.list());
  } catch (error) {
    if (!(error instanceof BricoleError) || error.code !== "forbidden") throw error;
    showEmpty("Allow this page to list your artifacts above.");
  }
  ```

A page calls its own artifact's tools on its own server, through `src/api.ts`, never through the shell.

## Links, views and cookies

- **Relative links only:** `api/todos`, `./assets/…`, never `/api/todos` or a full URL. The page is served at the app's root and under a pinned revision's path (`/__bricole/revisions/<n>/`). `vite.config.ts` sets `base: "./"` for the assets, and `src/api.ts` fetches relative paths.
- **A pinned revision runs no script.** The host serves it with `script-src 'none'`, so the React page shows only its `<noscript>` line there. Its assets still resolve, because their URLs are relative.
- **The starter uses search parameters** so every view loads the same entry document. The router has one route, `/`. A view is `?show=open`, parsed in `src/search.ts`, and the router's `basepath` is the directory the page was served from. To add a view, widen `parseSearch` and render it from the route. A comment on selected text records the view it was made on, such as `/?show=done`. A comment on a row records `/`, the view that shows every row, so the row is still there when its tick changes.
- **New templates** can use any router. Call `connect()` from `@bricole/sdk/browser` at browser startup to mirror the current pathname and query in the shell address. Ordinary links, `history.pushState`, `history.replaceState` and history traversal are handled automatically. Hash fragments stay inside the frame. A nested route such as `/items/42` must serve the correct document and assets on a fresh GET. A static SPA can declare its entry HTML as the manifest fallback. An app with server code handles unmatched document routes itself.
- **Generating a link from a CLI or tool** works even for an app without the SDK. Start with the artifact’s trusted shell URL, then set the app route as one query value: `const link = new URL(artifactUrl); link.searchParams.set("path", "/?show=open");`. The recipient signs in with their own grant. Use identifiers and filters that readers can share safely.
- **Cookies are named `__Host-app_…`, set with `Secure` and `Path=/` and no `Domain`.** These are the only cookies the host forwards to the server and passes back. The starter sets none. Server code receives only the request headers on the platform's allowlist and the `bricole-*` identity headers.

## Add a shadcn component

```sh
bunx shadcn@latest add dialog
```

The CLI reads `components.json` and writes the component to `src/components/ui/`, editable. It adds any npm dependency the component needs to `package.json`. Import it by a relative path: `import { Dialog } from "./components/ui/dialog.tsx"`. Use shadcn's tokens in `src/index.css` for colour and radius rather than new values. Light and dark follow the system: `src/main.tsx` sets `.dark` on `<html>` from `prefers-color-scheme`.

**Inside this repository,** the gate's dependency check resolves neither the `@/` alias nor a `.tsx` import without its extension. So write relative imports that name `.tsx` files in full. If a component the CLI writes imports a sibling as `@/components/ui/…`, change that import too. CSS loads from `index.html`, not from an import in `main.tsx`, because the linter refuses an unassigned import.

## Live updates and comments

- **Live.** After a tick or a save, the server publishes `{changed: [key]}` on the example's channel, `channel` in `src/todos.ts`. The view module exports `view = {component, channel, query}`, and `src/main.tsx` takes the channel and the query from it through `src/router.tsx`. It subscribes before the page first renders, so the stream starts opening before the first read. Every open page invalidates the view's query, so TanStack Query refetches through `api/todos`. It refetches as well when a dropped stream comes back (`live.onReconnect`), because notices sent meanwhile are lost. The event is a wake-up call, not data: the page never draws from it. The page also listens on `bricole` for `published` and offers a reload.
- **Who else is here.** `live.presence({ onPeer, onLeave })` returns `{ set(state), peers(), stop() }` for an app that shows who has the page open. It is not used here. The state is a small JSON value: its whole frame must fit in 2 KiB, or `set` throws `invalid-request`. Peers are per page, keyed by `connection`, so one person's two tabs are two peers. A page that never calls `set` is not seen, so call `set({})` first, even when only listing the others. `stop()` ends your handlers and the 15-second re-send; others keep your last state until your stream closes, or until 90 seconds pass without a send once they have seen your page re-send. A tab the browser freezes for longer can drop and come back as a new peer. Nothing is stored or replayed.
- **The page names the channel by type only.** `src/todos-page.tsx` imports `channel` with `import type` and writes `"todos" satisfies typeof channel`: a value import of `src/todos.ts` would bundle Drizzle into the page, and the type still fails a name that differs from the server's.
- **Comments.** Each row carries `data-bricole-entity="<key>"` and `data-bricole-label="<title>"`. A key matches `^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$`, so it never starts with `_`. The row's comment button calls `comments.propose({path: "/", part: {entity: key}, label})`. `annotate()` lets a reader comment on any text they select. `onReveal`, in `src/main.tsx`, opens the comment's view and waits for the view's query, so the shell finds the row. An agent reads an entity comment's `label`, then the todo's current state through `read_todos`, with `part.entity` as the key.

## Seed fictional todos

Seed only when asked, after the first publish, through the app's own tool, never through a migration. From the session connected to `/mcp`, call `call_artifact_tool` with `{"artifact": "art_…", "name": "save_todos", "arguments": <the contents of seed/todos.json>}`; it runs as you, with your role. A `pat_` token can instead `POST /api/artifacts/{id}/tools/save_todos` with the same JSON as the body, or call `save_todos` at `/a/{id}/mcp`. Saving the same keys again renames them and adds nothing.

## Update an existing project

From the linked app folder, run `bun update @bricole/sdk @bricole/cli`, then `bun run typecheck && bun test && bun run build`. Review and commit `package.json` and `bun.lock` together. Publish again to include the updated SDK at the original address. Keep `.bricole/artifact.json` and the existing migration history. The [CLI reference](https://docs.bricole.app/docs/cli-reference/#update-an-existing-project) covers version ranges and older projects.

## Outside this repository

A copy installs the SDK and CLI from npm with `bun install`. To try a development version, contributors can use tarballs instead. The folder needs nothing else from the repository: its tsconfigs extend its own `tsconfig.base.json`, and `typescript` is its own devDependency.

- **`bun run pack [--out <dir>]`** builds `@bricole/sdk` and `@bricole/cli` at the repository root and prints the absolute paths to `bricole-sdk-<version>-<hash>.tgz` and `bricole-cli-<version>-<hash>.tgz`. Relative output directories start at the repository root, with `dist/` as the default. Keep the tarballs in place while the copy refers to them.
- **`@bricole/sdk`** carries `browser.js` and `server.js` with the protocol constants they load bundled in, and their types. Its one dependency is Zod, for those types only: no Zod reaches the page or the server module.
- **`@bricole/cli`** includes a bundled Bun script, `cli.js`, and the JSON Schema for `bricole.json`. The executable is `bricole`.
- **Create the copy with `--packages <dir>`.** `bun packages/create/src/cli.ts <path> --template starter --packages <dir>` writes each dependency whose tarball is in `<dir>` as a `file:` path to it, so `bun install` in the copy needs nothing from the workspace. Pack into a fresh `<dir>`: the creator refuses a folder holding two tarballs of one package.
- **After packing again, `bun add` the new paths.** The version stays the same between releases, so the `<hash>`, taken from the tarball's contents, is what changes when a package does. A new path makes Bun install the new files. Running `bun install` or `bun add` again on an unchanged path can keep the old ones.

In the repository, `bun run pack-check` proves this path: it packs both, copies this folder to a temporary directory, points it at the tarballs, and runs install, typecheck, tests, build and `bunx bricole --version` and `--help`.

## Files

| Path                                  | What it is                                                                |
| ------------------------------------- | ------------------------------------------------------------------------- |
| `index.html`, `src/main.tsx`          | The page's entry: theme, `connect()`, comments, live, the router          |
| `src/router.tsx`, `src/search.ts`     | The one route, the view it renders, and its search-parameter views        |
| `src/todos-page.tsx`                  | The example view and its `view` export: component, live channel, query    |
| `src/api.ts`                          | `fetch` to the app's own routes, relative                                 |
| `src/components/ui/`, `src/index.css` | shadcn components and tokens                                              |
| `src/schema.ts`, `drizzle/`           | The tables and the `Database` type; drizzle-kit's SQL and journal         |
| `src/todos.ts`                        | The example's rules: parsing, `mayWrite`, the queries, its live `channel` |
| `src/server/index.ts`                 | Routes: `GET`/`POST api/todos`, `POST api/todos/{key}/tick`, `POST mcp`   |
| `src/server/tools.ts`                 | The tools: each entry's definition and its `run`                          |
| `src/server/mcp.ts`                   | The MCP handler: lists the tools and dispatches a call by name            |
| `src/server/context.ts`               | Each request's `ctx`: the caller, the database, `notify`                  |
| `src/server/db.ts`                    | Drizzle over `env.DB`, narrowed to `sql` and `transactionSync`            |
| `scripts/build.ts`                    | The second half of `bun run build`: server module, migrations, tool list  |
| `src/migrations.test.ts`              | `bricole.json`'s migrations match the journal; none rebuilds a table      |
| `bricole.json`, `template.json`       | The publish CLI's input; this template's catalog entry                    |
| `vite.config.ts`, `components.json`   | Vite (`base: "./"`) and the shadcn CLI's settings                         |
| `tsconfig*.json`                      | The strict settings in `tsconfig.base.json`, and one project per runtime  |
| `seed/todos.json`                     | Fictional todos to seed through `save_todos`                              |
