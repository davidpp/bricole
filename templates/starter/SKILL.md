---
name: starter
description: Start a React app on a Bricole host from the app starter. The starter has Vite, TanStack Router and Query, Tailwind and shadcn/ui on the page, and Drizzle on the artifact's own database. It also has live updates across tabs, comments on rows and two MCP tools. Its example is a todo list that shows each platform primitive once. Use when asked to make an app, a tool or a small shared database on Bricole and no narrower template fits. Also use to change the starter's schema, add a shadcn component, write a tool, or remove the example.
license: MIT
compatibility: Needs Bun 1.4.4 or later and creator access to a Bricole host. Sign in with bunx bricole login or connect over MCP. Unattended runs use an agent token.
metadata:
  template-version: "0.1.0"
---

# App starter on Bricole

A single-page React app with its own server module. The page (`src/`, built by Vite) talks only to its own server's JSON routes. The server module (`src/server/index.ts`) keeps rows in the artifact's own SQLite database through Drizzle, answers its own `POST /mcp`, and sends a live notice after every write. The platform supplies who is asking, the people list, comments and the event stream. The example, a todo list anyone with Contributor access adds to and ticks, shows each primitive once; you replace it.

This page is the path from a copy to a published app. **[REFERENCE.md](REFERENCE.md) holds the rest:** the stack, schema changes (expand and contract), links and cookies, shadcn, live and comments, the `pat_` path, rollback, and every file. Run every command from the app's folder unless a step says otherwise.

**Deep links work with the starter’s router.** Give each shareable view a pathname or query, such as `/?show=open`, and render the view from that URL on a fresh load. The starter already calls the browser SDK’s `connect()`, so ordinary links and History API navigation update the shell address that readers copy. [Links, views and cookies](REFERENCE.md#links-views-and-cookies) covers new templates and links generated outside the browser.

## Rules

- **Fictional data only.** Seed and test with rows you make up. Never put a real person's data, names or schedule in the folder, a commit or a log.
- **Never log personal data.** Titles and names are personal. Server code logs only that something failed, never a row, a name or a request body. The platform keeps what app code logs, and publishers can read it.
- **Protect credentials.** Let the CLI manage your sign-in. Supply an agent token through `BRICOLE_TOKEN` from your secret manager only for unattended runs. Keep credentials out of URLs, commits, pages and logs.
- **No secrets and no outbound network.** A bundle is readable by everyone who can publish, and it is kept forever. App code cannot call outside services.
- **The server decides every write.** The page hides what the viewer cannot do, but the rules module refuses (`mayWrite` in `src/todos.ts`). Keep the two in step.

## 1. Copy and rename

Copy with create-bricole: `bun create bricole <path> --template starter` copies the template, without `node_modules` or `dist`, into `<path>`, which must be empty or absent, and names the copy's package after the folder. `bun create bricole --list` names the other templates. Run `bun install` in the new folder to install the SDK and CLI.

Then, in the copy:

- in `src/server/mcp.ts`, change `serverInfo.name`;
- delete `template.json`, which lists a folder in the template catalog, unless you are making a new template (then update its `tools`, `seed`, `vocabulary` and `proof.tool`, including its `tags` and `default`, then run `bun run catalog` to regenerate `templates/index.json`).

## 2. Replace the example

A copy has never been published, so the example's table holds nothing to keep. (On an app that was published, follow REFERENCE.md, "Remove the example from a published app".) The example's name is in these places only:

- **Delete** `src/todos.ts`, `src/todos.test.ts`, `src/todos-page.tsx`, `seed/todos.json` and `drizzle/`.
- **`src/schema.ts`:** replace the `todos` table with yours. Keep the `Database` type.
- **`src/<thing>.ts`:** your rules and queries, with `mayWrite`, an exported live `channel` name, and the `Outcome` type that `answer` in `src/server/index.ts` maps to HTTP statuses. Test it in `src/<thing>.test.ts` against `bun:sqlite`, as `src/todos.test.ts` did.
- **`src/<thing>-page.tsx`:** your view. End it with `export const view = { component, channel, query }`, importing `channel` with `import type` and writing `"<name>" satisfies typeof channel`, so Drizzle stays out of the page.
- **`src/router.tsx`:** import `view` from your page. **`src/search.ts`:** your views in `parseSearch`.
- **`src/server/index.ts`:** your routes, and the import from `../todos`. **`src/server/tools.ts`:** your tools (step 3).
- **The cover:** `preview.html` draws the example for `public/preview.png`. Rewrite it for your page, or delete it with `scripts/cover.ts` and the `cover` script in `package.json` and use a screenshot instead (step 7).
- **Migrations:** with `drizzle/` deleted, run `bun run generate --name init`. It writes `drizzle/0000_init.sql`, the file `bricole.json` already lists.

Then `grep -rni todo src seed bricole.json index.html` finds nothing.

## 3. Add a tool

A tool is one entry in `tools` in `src/server/tools.ts`: `name`, `title`, `description`, `inputSchema`, `_meta: {"bricole/action": "data.read" | "data.write"}`, and `run(ctx, args)`. `run` parses `args`, checks `ctx.caller` with the page route's rule, and returns `{ok: true, value}` or `{ok: false, message}`. After a write it calls `await ctx.notify(channel, keys)`. Everything but `run` stays static: the build lists the tools with no database.

## 4. Build

```sh
bun run typecheck && bun test && bun run build
```

`dist/` is what you publish: the page, `server/index.js`, the listed migrations and `tools.json`.

## 5. Publish

Set `BRICOLE_URL` to the host's HTTPS address. Run `bunx bricole login` once and let the person approve the sign-in in their browser. An unattended run uses `BRICOLE_TOKEN` instead.

```sh
bunx bricole publish --title "Errands" --json
```

Keep `.bricole/artifact.json` in the project and run `bunx bricole publish --json` for later revisions.

### Alternative for a connected MCP session

Connected to the host's MCP server (`/mcp`, signed in as a person), you need no token. Set `BRICOLE_URL` to the host. For a local signed-in session, start `bun run dev --local-protocol https` and use `https://localhost:8787`. Follow the local certificate notes in the Bricole repository's `wiki/development.md`.

1. The first time, call `create_artifact` with only a `title`, and keep its `art_` ID.
2. Call `mint_publish_credential` with `{"artifact": "art_…"}`.
3. Run `mktemp`: it makes an empty file only you can read, outside the project, and prints its path. Write the answer there with your file tool, unchanged and on one line.
4. Publish from that file in a subshell whose exit trap deletes it, so the file goes whether the publish succeeds or fails and the command keeps the publish's exit status:

```sh
CREDENTIAL_FILE=/path/from/mktemp
(trap 'rm -f "$CREDENTIAL_FILE"' EXIT; bunx bricole publish --artifact art_… --credential-stdin --json < "$CREDENTIAL_FILE")
```

Name the artifact with `--artifact` on every publish here: a publish with `--artifact` never writes `.bricole/artifact.json`, so the folder stays unlinked. Mint again for every publish: a credential lasts 15 minutes and goes stale after any publish. Never put it in an argument, an environment variable, a URL, a log or a project file; the temporary file is the one exception, and it is deleted when the command ends. With a `pat_` token instead, see REFERENCE.md, "Publish with a `pat_` token".

## 6. Check it

The push's JSON answer is the check: `revision` is the new head, and `migrations.applied` lists the files that ran. Then call `discover` on the artifact once: its `tools.list` names your tools. Try each through `call_tool` `{artifact, name, arguments}` on the same connection, a read tool and then a write tool with fictional data, which runs as you (seeding: REFERENCE.md, "Seed fictional todos"). Nothing else needs reading. On `409 stale-revision`, someone else published first: read the head with `read_artifact`, bring their change into your folder, rebuild, then publish again with a fresh credential if using MCP; on `422 migration-failed` or `422 tools-invalid`, see REFERENCE.md, "What a publish does and answers".

With a CLI sign-in or an agent token, every platform tool named here runs as `bunx bricole call <tool>`, and `bunx bricole call <tool> --help` lists its arguments; the app's own tools go through `call_tool`, as `bunx bricole call call_tool --name read_todos --arguments '{}'` from the linked folder.

You cannot open the page yourself. Once someone has, `read_logs` shows anything it threw as `level: "error"` with `source: "page"`, its revision and path, so look there before asking what broke, and keep personal data out of what the page throws.

## 7. Replace the cover

`public/preview.png` is the cover: the picture people see for this app on their grid of artifacts. `bricole.json` names it as `"preview"`, and Vite copies `public/` into `dist/`. The one here is the example's default: `preview.html` draws the todos page on the built stylesheet, and `bun run cover` renders it with a Chrome on this machine (set `CHROME` to its binary if it is elsewhere). Once your app has its own page, replace the cover with a screenshot of the published app, with fictional data or the user's own, never private data from anywhere else. Keep it 16:10 (the default is 1200×750), PNG, JPEG or WebP, and under 1 MiB, then build and publish again. A JPEG or WebP keeps its own extension: change the `"preview"` key to match.
