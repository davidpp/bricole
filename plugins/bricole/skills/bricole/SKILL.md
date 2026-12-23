---
name: bricole
description: Make, publish and revise artifacts on a Bricole host, then share them. An artifact is a web page or a small app with its own address, sign-in, comments and saved revisions. Use when the person asks to publish, share or host something on Bricole, to start one from a template, to act on comments left on an artifact, to share or roll back one, or to connect this agent to a Bricole host.
license: MIT
compatibility: Needs a Bricole host's address and either this agent connected to its /mcp server, an agent token, or the person signed in with bricole login on this computer. Building needs Bun 1.4.4 or later.
---

# Use Bricole

Bricole hosts **artifacts**. An artifact is a bundle of files, and sometimes server code and a database, published at one stable address, `https://<host>/a/art_…`. The host adds sign-in, sharing, comments and a numbered revision for every publish. You build an artifact from a template on disk, publish it, and revise it from people's comments.

You reach the host two ways:

- **The `bricole` MCP server** at `https://<host>/mcp`. Its tools act as the person who signed in: list, create, comment, share, roll back.
- **The `bricole` command**, run with `bunx bricole` in a project folder. It uploads a build and publishes it, and with an agent token or the person's sign-in, `bunx bricole call <tool>` runs a platform tool, one the MCP server lists, from the shell. The person's sign-in covers their own operations; host administration needs an agent token.

## Before you start

1. **Confirm the host.** Use the person’s Bricole HTTPS origin. For a new installation, follow [the setup guide](https://bricole.app/setup.md). Ask how people should sign in before configuration and get approval for Cloudflare changes. Wait for the person to claim the first admin account.
2. **Verify access before creating a project.** Over MCP, call `list_artifacts` with `relation: "owned"`. In a shell, set `BRICOLE_URL` to the confirmed origin and run `bunx --package @bricole/cli bricole call list_artifacts --relation owned`. An empty list confirms read access. Reuse a working connection. If you need to sign in, [connect](#connect) and check again. An exported `BRICOLE_TOKEN` takes precedence over a sign-in.
3. **Make one artifact.** Confirm creator or admin access. For a new installation or an explicit quickstart request, [create or resume the private quickstart](https://docs.bricole.app/docs/collaborative-document/#create-a-private-quickstart) unless the person asked for another deliverable. Otherwise do the requested work. Keep the project and artifact ID for retries.
4. **Use the installed CLI.** Run `bun install` in the project. Official templates include `@bricole/cli`, which provides the `bricole` executable. In another project, add it with `bun add --dev @bricole/cli`. Outside a project, use `bunx --package @bricole/cli bricole` in place of `bunx bricole`.

## Connect

**Claude Code.** The Bricole plugin adds the server from the host address it asked for at install. Without the plugin, add it:

```sh
claude mcp add --transport http bricole https://bricole.example.com/mcp
```

Then the person signs in: `/mcp`, select `plugin:bricole:bricole` (or `bricole`), **Authenticate**.

**Codex.** Codex plugins cannot ask for an address, so add the server whether or not the plugin is installed:

```sh
codex mcp add bricole --url https://bricole.example.com/mcp
```

It starts the sign-in right away. To sign in again later: `codex mcp login bricole`.

Either way, a browser opens on the host's sign-in, then a consent page that names the agent and lists what it will be able to do. The person approves it there; you cannot do it for them. Start a new session afterwards if the `bricole` tools do not appear.

### Sign in from the shell

`bunx bricole login` signs the person in for the command, with no MCP server and no token. It is the one command that waits on a person, up to 10 minutes, so start it in the background, or with a timeout of at least 10 minutes:

1. Run `bunx bricole login` with `BRICOLE_URL` exported.
2. Read the line it prints on stderr: `To sign in to <host>, open <address> in a browser; …`. The command also tries to open that address in the browser. Give the address to the person and ask them to open it if no browser opened.
3. The person allows **Bricole CLI** on the consent page. You cannot do it for them.
4. Wait for the command to exit. Exit 0 prints `Signed in to <host>`; from then on `bunx bricole` in this computer's shell works as the person, for their own operations. Host administration, such as issuing tokens, still needs an agent token.

Over SSH or in a container, the person’s browser may end at an address beginning `http://127.0.0.1` that does not load. Keep `login` running. Have the person paste that address into the waiting foreground command, or pass it privately over stdin to `bunx bricole login --finish` in the same project on the computer running `login`. The address contains a one-time code. Keep it out of chat, arguments and logs. Wait for the original `login` to report success. See [remote sign-in](https://docs.bricole.app/docs/cli-reference/#from-another-computer).

## Start from a template

```sh
bun create bricole@latest --list --from https://github.com/davidpp/bricole.git --ref main
bun create bricole@latest field-station --template mockup --from https://github.com/davidpp/bricole.git --ref main
cd field-station
bun install
```

These commands use Git to read the [current catalog](https://github.com/davidpp/bricole/tree/main/templates). To pin a template revision, replace `main` in both commands with its full commit SHA. Without Git, omit `--from` and `--ref` from both commands and choose a template listed in the bundled snapshot.

Use [`docs` for shared writing](https://docs.bricole.app/docs/collaborative-document/) with the [brief preset](https://docs.bricole.app/docs/collaborative-document/#start-a-brief) for briefs, `board` for a team's list of items and `mockup` for editable HTML.

For a new React app, choose `blank` and edit `src/App.tsx`. Choose `starter` for a full-stack example with a server, SQLite, live updates and MCP tools.

**Read the project's `SKILL.md` next.** It says how that template builds, what its files mean and which rules it holds you to. This skill covers only what every artifact shares.

For an existing project, keep the source and `.bricole/artifact.json`. To [update in place](https://docs.bricole.app/docs/cli-reference/#update-an-existing-project), run `bun update @bricole/sdk @bricole/cli`, typecheck, rebuild and publish. That guide also covers migrating a project created with `create-bricole@0.1.3`.

Use fictional content until the person gives you the real thing. Never put private data in a test artifact, a commit or a log.

## Publish

Build first, with the template's command, usually `bun run build`. Then publish the way your credential allows.

**Connected over MCP (the plugin's way).** The command cannot create an artifact with a minted credential, so create it with the tool once and keep its ID.

1. First time only: make up a UUID and call `create_artifact` with a `title` and that UUID as `requestKey`. If the answer is lost, call again with the same key: you get the same artifact, not a second one. Keep the `art_` ID. Write it where the next session finds it, such as the project's `AGENTS.md`.
2. Call `mint_publish_credential` with that `artifact`. Its answer is a secret that lands in your context.
3. Hand the answer to the command on stdin, never in command text. A shell command you run is itself an argument to a shell and can be logged, so the credential must not appear in it, not even in a heredoc. Create a private file, write the answer into it with your file-writing tool, publish from it and delete it:

```sh
mktemp
```

```sh
(trap 'rm -f "$CREDENTIAL_FILE"' EXIT; bunx bricole publish --artifact "$ARTIFACT" --credential-stdin < "$CREDENTIAL_FILE")
```

`mktemp` creates an empty private file outside the project and prints its path. Write the mint’s whole answer there as one JSON line. Set `CREDENTIAL_FILE` to the path and `ARTIFACT` to the artifact ID. The second command deletes the file on exit. If you cannot pass the credential safely, use [CLI sign-in](#sign-in-from-the-shell). A publish with `--artifact` writes no local link. Keep passing the same ID for later revisions.

A credential lasts 15 minutes and names the head revision it was minted at. Mint a new one before every publish. Never put it in a command's arguments, an environment variable, a message or a file you keep.

**With an agent token or a sign-in.** If a secret manager supplied `BRICOLE_TOKEN` or the person signed in with `bunx bricole login`, run the first command once. Use the second after changing and rebuilding the project.

```sh
bunx bricole publish --title "Field station opening"
bunx bricole publish
```

The first run creates the artifact and links this folder to it in `.bricole/artifact.json`. Commit that file. Every later run publishes the next revision of the same artifact. Never print the token or write it anywhere.

Either way, the command prints the revision and the address. Give the person the address. Add `--json` to read the `artifact`, `revision` and `url` fields instead.

## From the shell

With an agent token or a `bunx bricole login` sign-in and no MCP connection, each platform tool named here runs as `bunx bricole call <tool>`, each argument a flag of the same name:

```sh
bunx bricole call list_comments
bunx bricole call add_comment --revision 2 --inReplyTo cmt_… --body "Added the ferry times."
bunx bricole call grant_access --actor act_… --role contributor
```

- `bunx bricole call --help` lists every platform tool, plus `describe` for the public `GET /api` reference. `bunx bricole call <tool> --help` lists its arguments, says which are required and names the errors it can answer. Read it before using a tool for the first time.
- A value is text where the argument takes a string, and JSON otherwise: `--resolved true`, `--target '{}'`. `--input <file>` takes the whole arguments object instead.
- A secret, such as a share link's password, is refused as a flag. Write `{"password": "…"}` to a `mktemp` file with your file-writing tool, pass it as `--input`, and delete it.
- In the linked folder, `--artifact` defaults to the link. Anywhere else, pass `--artifact art_…`.
- The answer is the tool's JSON on one line, as over MCP, with exit 0. A failure is a sentence, sometimes with a `Try:` line, and exits 1 when the host refused or could not be reached, and 2 when the command was not understood and nothing was sent. The sentence is the diagnosis.
- A tool whose `--help` lists `--requestKey` is a keyed write, and `call` makes up the key itself. If the connection drops, the sentence names that key and the `Try:` line is the same command with it: running it is safe, and the write happens at most once. With `--input -` there is no `Try:` line: send the same document again with that `requestKey` in it. Any other write, such as `call_artifact_tool` or `set_share_link`, has no key: read the current state before you send it again.

## Revise from comments

1. Call `list_comments` with the `artifact`. Each comment names its target: the whole artifact, or a passage with the exact words and a label for where they sit.
2. Find the passage by its words in your source. Change the source, rebuild and publish again.
3. Answer with `add_comment`: the `artifact`, `inReplyTo` set to the thread's first comment ID, `revision` set to the revision you published, a `body` saying what you changed, and a `requestKey`.
4. Call `resolve_comment` when the request is done: the `artifact`, `comment` set to the thread's first comment ID, `resolved: true`, `expected` set to the thread's resolution version (0 if it was never resolved), and a `requestKey`. Leave a thread open if the person should decide.

Over MCP, make up one UUID as the `requestKey` for each write, and send the same one again if you retry that write after a lost answer. A new key on a retry posts the reply twice.

To pick up only new comments next time, keep the `next` of the last full page and pass it back as `after`.

## Share

- **With people on the host:** call `grant_access` with the `artifact`, their `actor` (`act_` ID) and a `role`: `viewer`, `contributor`, `editor` or `owner`. To let someone comment, choose `contributor` only if they may also write app data. `list_artifact_members` shows who has access already. To remove a grant, call `revoke_access` with the `artifact` and `actor`. A person gets an `act_` ID when they first sign in, so someone who has never signed in cannot be granted yet.
- **With everyone in the workspace:** call `set_workspace_access` with the `artifact` and `role` `viewer`, or `contributor` if they may also comment and write app data (owners only). Then give them the artifact's address: it does not appear in their library. Send `role: null` to stop.
- **With anyone, by link:** call `set_share_link` with `enabled: true` (owners only), and optionally a `password` or an `expiresAt`. Give the person the `url` it answers. Updating an active link keeps its URL. Turning it off and back on replaces the URL, as does `reset_share_link`.

Share only what the person asked you to share.

## Roll back

With a token or a sign-in, in the linked folder:

```sh
bunx bricole rollback 3
```

Connected over MCP: call `read_revision` for revision 3, then call `publish_revision` with its unchanged `manifest` and `expectedRevision` set to the current head from `read_artifact`. A rollback is a new revision, so nothing is lost. Data an app saved in its database stays as it is.

## Use an artifact's own tools

Call `inspect_artifact` with the `artifact` ID. Check the returned `actor`, `role` and `artifact.revision` before writing. In a linked folder, `bunx bricole call inspect_artifact` gives the same view for the CLI’s credential.

- `operations` lists the platform tools you may call on this artifact. Each entry has only the callable name, as in `{"name":"list_comments"}`. Check MCP’s `tools/list` or the command’s `--help` for arguments.
- If the app has tools, `tools.list` gives each one’s name, description and `inputSchema`. Run it through `call_artifact_tool`, with `artifact`, `name` and the app’s input inside `arguments`. For example, from a linked board folder:

```sh
bunx bricole call call_artifact_tool --name read_items --arguments '{}'
```

Unknown platform arguments are rejected before the tool runs. Check the schema rather than dropping an argument that was meant to restrict a write.

## When something fails

| What you see                                              | What to do                                                                                                                                                                                                                           |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `unauthenticated` from a tool                             | The sign-in expired or never happened. Ask the person to authenticate again, as in [Connect](#connect).                                                                                                                              |
| `The host did not accept BRICOLE_TOKEN`                   | The token is wrong or was revoked. Ask the person to replace it in their secret manager.                                                                                                                                             |
| `not-signed-in` from `bunx bricole`                       | No token is exported and nobody signed in to this host here. Run `bunx bricole login` in the background and relay its address, as in [Sign in from the shell](#sign-in-from-the-shell), or use an agent token from a secret manager. |
| `signed-out` from `bunx bricole`                          | The sign-in was disconnected or went unused too long. Sign in again the same way, as in [Sign in from the shell](#sign-in-from-the-shell).                                                                                           |
| `forbidden` on `create_artifact` or a first publish       | Their host role cannot create artifacts. Their host's admin can make them a creator.                                                                                                                                                 |
| `forbidden` on `mint_publish_credential` or a publish     | They cannot publish this artifact. An owner of it can make them an editor or owner.                                                                                                                                                  |
| `BRICOLE_URL is not set`                                  | Export the host's address, then run the command again.                                                                                                                                                                               |
| The credential has expired                                | Mint a new one and publish again.                                                                                                                                                                                                    |
| `409 stale-revision`, or the head moved since you minted  | Someone published since. Read the head, merge their change into your source and rebuild. Then mint and publish.                                                                                                                      |
| A tool answers `not-found` for an artifact you were given | It is not shared with this person, or the ID is wrong. Ask them to check the address.                                                                                                                                                |
| `newer-revision` from `bunx bricole publish`              | Someone published since this folder's last publish. Call `read_revision` for the `currentRevision` it names, merge their change into your source and rebuild. Only then run the `--replace <n>` command its `try` offers.            |
| `link-ahead` from `bunx bricole publish`                  | The link records a revision the host no longer has, as after a restore. Call `read_revision` for the `currentRevision` it names and check your source against it. Only then run the `--replace <n>` command its `try` offers.        |

When a command fails, read its sentence first: it is the diagnosis. When a `Try:` line (`try` under `--json`) is printed, it is a command to run as printed; not every failure has one. Never run a `Try:` blindly: one that publishes with `--replace` comes after you have read that revision, as above. When the sentence says only an admin or an owner can fix it, such as a role they grant, tell the person. An address in a message, or the `url` under `--json`, is for reading with your tools, such as `read_revision`; never open it in a browser. `bunx bricole <command> --help` lists a command's flags.
