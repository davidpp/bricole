---
name: bricole
description: Make, publish and revise artifacts on a Bricole host, then share them. An artifact is a web page or a small app with its own address, sign-in, comments and saved revisions. Use when the person asks to publish, share or host something on Bricole, to start one from a template, to act on comments left on an artifact, to share or roll back one, or to connect this agent to a Bricole host.
license: MIT
compatibility: Needs a Bricole host's address and either this agent connected to its /mcp server, an agent token, or the person signed in with bricole login on this computer. Building needs Bun.
---

# Use Bricole

Bricole hosts **artifacts**. An artifact is a bundle of files, and sometimes server code and a database, published at one stable address, `https://<host>/a/art_…`. The host adds sign-in, sharing, comments and a numbered revision for every publish. You build an artifact from a template on disk, publish it, and revise it from people's comments.

You reach the host two ways:

- **The `bricole` MCP server** at `https://<host>/mcp`. Its tools act as the person who signed in: list, create, comment, share, roll back.
- **The `bricole` command**, run with `bunx bricole` in a project folder. It uploads a build and publishes it, and with an agent token or the person's sign-in, `bunx bricole call <tool>` runs a platform tool, one the MCP server lists, from the shell. The person's sign-in covers their own operations; host administration needs an agent token.

## Before you start

1. **Know the host.** Ask the person for their Bricole address if you do not have it, such as `https://bricole.example.com`. If they have none, someone has to run a host first: send them to the [installation guide](https://docs.bricole.app/docs/installation/). Never guess an address.
2. **Set the host for the command.** `export BRICOLE_URL=https://bricole.example.com`. The command has no default host.
3. **Know your credential.** If the person gave you an agent token, `pat_…`, in `BRICOLE_TOKEN`, or signed in with `bunx bricole login` on this computer, you can work without the MCP server: skip [Connect](#connect), use the command path in [Publish](#publish), and run the platform tools this skill names as in [From the shell](#from-the-shell). An exported `BRICOLE_TOKEN` is used before the sign-in. To sign the person in from the shell, see [Sign in from the shell](#sign-in-from-the-shell). Otherwise you work as the person through the `bricole` MCP server. Call `list_artifacts` with `relation: "owned"`: a list, even an empty one, means you are connected. If the tools are missing or answer `unauthenticated`, follow [Connect](#connect).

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

The host sends the sign-in back to `127.0.0.1` on the computer that runs `login`, and must be `https://` unless it runs on this computer. Over SSH or in a container, the person's browser is on another computer: after **Allow** it ends on an address beginning `http://127.0.0.1` that does not load. Ask the person to copy that whole address from the address bar and give it to you, then, while `login` still runs, pipe it on one line to `bunx bricole login --finish` (never as an argument). `--finish` exits 0 when the waiting `login` took it, and `login` then exits as in step 4.

## Start from a template

```sh
bun create bricole --list
bun create bricole field-station --template brief
cd field-station
bun install
```

Pick the template that fits the request: `brief` for a page one person writes, `docs` for a document people edit together, `board` for a team's list of items, `mockup` for editable HTML, `starter` for an app with a database and tools. The list says what each one is.

**Read the project's `SKILL.md` next.** It says how that template builds, what its files mean and which rules it holds you to. This skill covers only what every artifact shares.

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
bunx bricole publish --artifact art_… --credential-stdin < /path/from/mktemp; rm -f /path/from/mktemp
```

`mktemp` creates an empty file only you can read, outside the project, and prints its path. Write the mint's whole answer there as one JSON line, then run the second command with that path. Delete the file even when the publish fails. If you have no file-writing tool, you cannot pass the credential safely: ask the person for an agent token instead.

A credential lasts 15 minutes and names the head revision it was minted at. Mint a new one before every publish. Never put it in a command's arguments, an environment variable, a message or a file you keep.

**With an agent token or a sign-in.** If the person gave you a `pat_` token in `BRICOLE_TOKEN`, or signed in with `bunx bricole login`, the command does everything, with no mint:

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
bunx bricole call comment --revision 2 --inReplyTo cmt_… --body "Added the ferry times."
bunx bricole call grant --actor act_… --role contributor
```

- `bunx bricole call --help` lists every platform tool. `bunx bricole call <tool> --help` lists its arguments, says which are required and names the errors it can answer. Read it before a tool you have not used.
- A value is text where the argument takes a string, and JSON otherwise: `--resolved true`, `--target '{}'`. `--input <file>` takes the whole arguments object instead.
- A secret, such as a share link's password, is refused as a flag. Write `{"password": "…"}` to a `mktemp` file with your file-writing tool, pass it as `--input`, and delete it.
- In the linked folder, `--artifact` defaults to the link. Anywhere else, pass `--artifact art_…`.
- The answer is the tool's JSON on one line, as over MCP, with exit 0. A failure is a sentence, sometimes with a `Try:` line, and exits 1 when the host refused or could not be reached, and 2 when the command was not understood and nothing was sent. The sentence is the diagnosis.
- A tool whose `--help` lists `--requestKey` is a keyed write, and `call` makes up the key itself. If the connection drops, the sentence names that key and the `Try:` line is the same command with it: running it is safe, and the write happens at most once. With `--input -` there is no `Try:` line: send the same document again with that `requestKey` in it. Any other write, such as `call_tool` or `set_share_link`, has no key: read the current state before you send it again.

## Revise from comments

1. Call `list_comments` with the `artifact`. Each comment names its target: the whole artifact, or a passage with the exact words and a label for where they sit.
2. Find the passage by its words in your source. Change the source, rebuild and publish again.
3. Answer with `comment`: the `artifact`, `inReplyTo` set to the thread's first comment ID, `revision` set to the revision you published, a `body` saying what you changed, and a `requestKey`.
4. Call `resolve_comment` when the request is done: the `artifact`, `comment` set to the thread's first comment ID, `resolved: true`, `expected` set to the thread's resolution version (0 if it was never resolved), and a `requestKey`. Leave a thread open if the person should decide.

Over MCP, make up one UUID as the `requestKey` for each write, and send the same one again if you retry that write after a lost answer. A new key on a retry posts the reply twice.

To pick up only new comments next time, keep the `next` of the last full page and pass it back as `after`.

## Share

- **With people on the host:** call `grant` with the `artifact`, their `act_` ID and a `role`: `viewer`, `contributor`, `editor` or `owner`. `list_people` shows who has access already. A person gets an `act_` ID when they first sign in, so someone who has never signed in cannot be granted yet.
- **With anyone, by link:** call `set_share_link` with `enabled: true` (owners only), and optionally a `password` or an `expiresAt`. Give the person the `url` it answers. Turning the link on again replaces it, and the old one stops working.

Share only what the person asked you to share.

## Roll back

With a token or a sign-in, in the linked folder:

```sh
bunx bricole rollback 3
```

Connected over MCP: call `read_revision` for revision 3, then `publish` its `manifest` unchanged, with `expectedRevision` set to the current head from `read_artifact`. A rollback is a new revision, so nothing is lost. Data an app saved in its database stays as it is.

## Use an artifact's own tools

Some artifacts declare tools of their own, such as a board's `read_items` and `upsert_items`. Call `discover` with the `artifact`: its `tools.list` names them. Then `call_tool` runs one as the person. They are not platform tools, so `bunx bricole call read_items` answers `Unknown operation`; from the shell, run one through `call_tool`, as `bunx bricole call call_tool --name read_items --arguments '{}'` from the linked folder.

## When something fails

| What you see                                              | What to do                                                                                                                                                                                                                    |
| --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `unauthenticated` from a tool                             | The sign-in expired or never happened. Ask the person to authenticate again, as in [Connect](#connect).                                                                                                                       |
| `The host did not accept BRICOLE_TOKEN`                   | The token is wrong or was revoked. Ask the person for a new agent token.                                                                                                                                                      |
| `not-signed-in` from `bunx bricole`                       | No token is exported and nobody signed in to this host here. Run `bunx bricole login` in the background and relay its address, as in [Sign in from the shell](#sign-in-from-the-shell), or ask for an agent token.            |
| `signed-out` from `bunx bricole`                          | The sign-in was disconnected or went unused too long. Sign in again the same way, as in [Sign in from the shell](#sign-in-from-the-shell).                                                                                    |
| `forbidden` on `create_artifact` or a first publish       | Their host role cannot create artifacts. Their host's admin can make them a creator.                                                                                                                                          |
| `forbidden` on `mint_publish_credential` or a publish     | They cannot publish this artifact. An owner of it can make them an editor or owner.                                                                                                                                           |
| `BRICOLE_URL is not set`                                  | Export the host's address, then run the command again.                                                                                                                                                                        |
| The credential has expired                                | Mint a new one and publish again.                                                                                                                                                                                             |
| `409 stale-revision`, or the head moved since you minted  | Someone published since. Read the head, merge their change into your source and rebuild. Then mint and publish.                                                                                                               |
| A tool answers `not-found` for an artifact you were given | It is not shared with this person, or the ID is wrong. Ask them to check the address.                                                                                                                                         |
| `newer-revision` from `bunx bricole publish`              | Someone published since this folder's last publish. Call `read_revision` for the `currentRevision` it names, merge their change into your source and rebuild. Only then run the `--replace <n>` command its `try` offers.     |
| `link-ahead` from `bunx bricole publish`                  | The link records a revision the host no longer has, as after a restore. Call `read_revision` for the `currentRevision` it names and check your source against it. Only then run the `--replace <n>` command its `try` offers. |

When a command fails, read its sentence first: it is the diagnosis. When a `Try:` line (`try` under `--json`) is printed, it is a command to run as printed; not every failure has one. Never run a `Try:` blindly: one that publishes with `--replace` comes after you have read that revision, as above. When the sentence says only an admin or an owner can fix it, such as a role they grant, tell the person. An address in a message, or the `url` under `--json`, is for reading with your tools, such as `read_revision`; never open it in a browser. `bunx bricole <command> --help` lists a command's flags.
