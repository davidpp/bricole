# Publish a first artifact with Bricole

Use a terminal with [Bun](https://bun.sh) 1.4.4 or later. Ask the person for their Bricole host's HTTPS address and confirm they have creator access. If they need a host, follow [Install a Bricole host](https://docs.bricole.app/docs/installation/) in their Cloudflare account first.

## Build the page

Choose a new folder. The brief template builds a Markdown page.

```sh
bun create bricole field-station --template brief
cd field-station
bun install
```

Read `SKILL.md` in the new folder. Edit `brief.md` with the person's content or a fictional example. Run `bun run build`.

## Sign in and publish

An unattended run uses an agent token supplied through `BRICOLE_TOKEN` by a secret manager instead of login. Never put a token in a command, message, URL, project file or log. If you already have an authenticated MCP connection, you can use the [connected-agent path](https://docs.bricole.app/docs/publishing/#publish-from-a-connected-agent) instead of these sign-in and publish steps.

Replace the example host with the address they gave you.

```sh
export BRICOLE_URL=https://bricole.example.com
bunx bricole login
```

Leave the command running while the person approves the sign-in in a browser. If the browser did not open, give them the sign-in address printed by the CLI. For [a browser on another computer](https://docs.bricole.app/docs/connect-your-agent/#sign-in-from-the-command-line), follow the CLI's instructions to finish.

```sh
bunx bricole publish --title "Field station"
```

Send the person the printed artifact address. Keep `.bricole/artifact.json` with the project. To update the same page, edit `brief.md`, run `bun run build`, then `bunx bricole publish`.
