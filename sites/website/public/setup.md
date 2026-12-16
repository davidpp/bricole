# Publish a first artifact with Bricole

Use [Bun](https://bun.sh) 1.4.4 or later. All packages install from npm.

## Choose the host

**Existing host.** Confirm its HTTPS address and creator or admin access, then skip to [Build the page](#build-the-page).

**New host.** Confirm the person has Workers Paid and an active DNS zone in the same Cloudflare account. Follow [Install a Bricole host](https://docs.bricole.app/docs/installation.md) in a separate private folder. Pin the operator with `bun add --dev --exact @bricole/operator`. Review DNS and sign-in changes with the person before applying them.

Show them the output of `bunx bricole-operator plan --new`. Once they approve, have them run `bunx bricole-operator deploy --new --save` in a private terminal, store the printed secrets securely and claim the first admin account at `/setup`. Keep `bricole.jsonc`, `package.json` and `bun.lock` together for [host upgrades](https://docs.bricole.app/docs/installation/#upgrade-a-host).

## Build the page

If the person wants a shared document, meeting notes or a handbook that people edit together, follow [Publish a collaborative document](https://docs.bricole.app/docs/collaborative-document.md) instead of the brief steps below. Use `bun create bricole field-notes --template docs` and replace the sample in the published document.

For a one-author page or a first demo, use the brief. Start outside the host folder. Choose an unused project name. The brief template includes `@bricole/sdk` and the `bricole` command from `@bricole/cli`.

```sh
bun create bricole field-station --template brief
cd field-station
bun install
```

Read `AGENTS.md` and `SKILL.md` in the new folder. Edit `brief.md` with the person's content or a fictional example. Run `bun run build` there and check `dist/index.html`.

## Sign in and publish

Replace the example with the host's HTTPS origin.

```sh
export BRICOLE_URL=https://bricole.example.com
```

If you already have an authenticated MCP connection, follow the [connected-agent publishing steps](https://docs.bricole.app/docs/publishing/#publish-from-a-connected-agent) instead of the commands below. Send the person the artifact link and keep its ID for updates.

For interactive use, run `bunx bricole login` once. Leave it running and give the person the printed sign-in address. For [a remote browser](https://docs.bricole.app/docs/connect-your-agent/#sign-in-from-the-command-line), paste the final loopback address into the waiting terminal or pipe it to `bunx bricole login --finish` on the computer running the CLI.

For unattended runs, skip login and load `BRICOLE_TOKEN` from a secret manager. Never put a token in a command, message, URL, project file or log.

```sh
bunx bricole publish --title "Field station"
```

Send the person the printed artifact address. Keep `.bricole/artifact.json` with the project. To update the same page, edit `brief.md`, run `bun run build`, then `bunx bricole publish`. To refresh the SDK and CLI within the project's version ranges, run `bun update @bricole/sdk @bricole/cli` before rebuilding.
