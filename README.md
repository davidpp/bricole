# Bricole

Bricole is an open-source host for the pages and small apps people build with agents. You run it in your own Cloudflare account, on your own domain, behind the sign-in you choose. Each artifact gets a stable address on its own origin, a list of the people who may open it, revisions you can roll back, and, in every official template, comments anchored to the passage a reader selected. Claude Code, Codex and a shell script publish through the same HTTP and MCP operations, so the next agent can read a reader's comment and publish the fix at the same address.

It is for teams who already build with agents and want that work on a host they control, where colleagues can open it and comment on it.

## Publish an artifact

With [Bun](https://bun.sh) 1.4.4 or later and creator access to a Bricole host, you can publish an interactive HTML mockup. Replace the example address with your own. If you need a host, [run one on Cloudflare](#run-your-own-host) or [try the local demo](#try-it-locally).

```sh
bun create bricole@latest field-station --template mockup
cd field-station
bun install
bun run build
export BRICOLE_URL=https://bricole.example.com
bunx bricole login
bunx bricole publish --title "Field station"
```

Approve the sign-in in your browser. The publisher prints the page's address and saves its link in `.bricole/artifact.json`. Commit that file with the project. It contains the host, artifact ID and revision, all safe to share with collaborators.

Edit `index.html`, then run `bun run build` and `bunx bricole publish` to update the same page. For unattended publishing, supply an [agent token](https://docs.bricole.app/docs/installation/#issue-your-first-agent-token) through `BRICOLE_TOKEN` from your secret manager.

[Publish your first artifact](https://docs.bricole.app/docs/first-artifact/) walks through the example. The [CLI reference](https://docs.bricole.app/docs/cli-reference/) covers commands, rollback and [upgrading an existing project](https://docs.bricole.app/docs/cli-reference/#update-an-existing-project).

## Choose a template

Browse the [official templates and agent guides](templates/) for a [collaborative document](https://docs.bricole.app/docs/collaborative-document/), HTML mockup, team board, empty React app or full-stack example. `bun create bricole@latest --list` shows the snapshot bundled with the creator. To copy the current Blank app from GitHub, run this with Git installed.

```sh
bun create bricole@latest my-app --template blank --from https://github.com/davidpp/bricole.git --ref main
```

Edit `src/App.tsx` in `my-app`. For a working example with SQLite, live updates and MCP tools, replace `blank` with `starter` in the command above.

## Connect your agent

Give your agent [the setup guide](https://bricole.app/setup.md) to publish a first artifact. It uses your existing host or shows you the proposed Cloudflare changes before deploying a new one.

An agent with a terminal can run the [commands above](#publish-an-artifact). In a project with `@bricole/cli` installed, `bunx bricole` runs the local executable. For an agent on another computer, follow the [remote sign-in steps](https://docs.bricole.app/docs/connect-your-agent/#sign-in-from-the-command-line).

To use MCP, replace the example origin with your host’s address. In Codex, run `codex mcp add bricole --url https://bricole.example.com/mcp`. In Claude Code, run `claude mcp add --transport http bricole https://bricole.example.com/mcp` and choose **Authenticate** for `bricole` in `/mcp`. Review and approve the connection in your browser.

[Connect your agent](https://docs.bricole.app/docs/connect-your-agent/) covers checking access and installing the optional [Bricole skill](plugins/bricole/skills/bricole/SKILL.md).

## Run your own host

The default is one host per installation. For an Access-only pilot that provisions isolated personal subdomains on a new Worker, see [managed personal hosts](https://docs.bricole.app/docs/operator-configuration/#managed-personal-hosts).

You need a Cloudflare account on Workers Paid and a domain whose zone is active in it. People sign in with emailed codes, Cloudflare Access or your OpenID Connect provider.

Start in a new folder outside any existing JavaScript project. If you already have a configuration repository, keep its existing `package.json` and start at `bun add`.

```sh
mkdir my-host && cd my-host &&
  printf '%s\n' '{"private":true}' > package.json
bun add --dev --exact @bricole/operator
bunx bricole-operator init
```

Replace the examples in `bricole.jsonc` with your account, Worker names, domains and sign-in settings. Check the configuration locally, then sign in to Cloudflare.

```sh
bunx bricole-operator check
bunx bricole-operator login
```

Complete the DNS and sign-in setup printed by `check`. Review the plan before deploying a new host. For an [existing host](https://docs.bricole.app/docs/installation/#upgrade-a-host), keep the same configuration and omit `--new` and `--save`.

```sh
bunx bricole-operator plan --new
```

If the account and proposed changes are correct, install from a private terminal.

```sh
bunx bricole-operator deploy --new --save
```

Keep the operator token and one-time setup code in a secret manager. Open the printed setup address to become the first admin. `--save` records the storage IDs for future upgrades. Keep `bricole.jsonc`, `package.json` and `bun.lock` together in your own configuration repository. [Install a Bricole host](https://docs.bricole.app/docs/installation/) covers sign-in providers, inviting creators and upgrades.

## Try it locally

From a [checkout](CONTRIBUTING.md) with [mise](https://mise.jdx.dev/) installed, start a local host with a fictional creator:

```sh
mise install
bun install --frozen-lockfile
bun run demo
```

```
Wrote apps/host/.dev.vars with a fresh operator token.
Starting Bricole at https://localhost:8787. Wrangler's output goes to apps/host/.wrangler/demo.log.

Bricole is running at https://localhost:8787. Press Ctrl-C to stop it.

Sign in as Avery Lund, a fictional creator, in a browser that accepts the self-signed certificate:

  https://localhost:8787/auth/dev?actor=act_vkb7edvua3ydw6j7okkbiojlf5&next=/

Point the bricole CLI or an agent at it from another shell:

  export BRICOLE_URL=https://localhost:8787
  export BRICOLE_TOKEN=pat_…
  export NODE_TLS_REJECT_UNAUTHORIZED=0   # the local certificate is self-signed
```

In another shell at the checkout's root, paste the `BRICOLE_URL` and `BRICOLE_TOKEN` lines. Leave out the `NODE_TLS_REJECT_UNAUTHORIZED` line: exported, it also turns off certificate checks for `bun install`, so here it is set on the publish command alone. Then scaffold a mockup from the packed packages and publish it:

```sh
bun run pack --out ../packed
bun packages/create/src/cli.ts ../demo-mockup --template mockup --packages ../packed
cd ../demo-mockup
bun install
bun run build
NODE_TLS_REJECT_UNAUTHORIZED=0 bunx bricole publish --title "Demo mockup"
```

```
Published "Demo mockup", revision 1.
  https://localhost:8787/a/art_crtgk3t7lfxt5cjbahwg656pug
Linked this folder to it in .bricole/artifact.json.
```

Open that address in the browser where you followed the sign-in link. Each run of `bun run demo` issues a new token for the same creator.

## Changelog

Each package has its own release notes. The operator version also identifies the host and identity Workers it deploys.

- [Host and operator](packages/operator/CHANGELOG.md)
- [SDK](packages/sdk/CHANGELOG.md)
- [CLI](packages/publish/CHANGELOG.md)
- [Project creator and templates](packages/create/CHANGELOG.md)

Commit IDs in older release notes don't resolve in the public Git history. Browse the [release tags](https://github.com/davidpp/bricole/tags) to find source snapshots for tagged versions.

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) runs a local host and the checks every change passes. The [wiki](wiki/README.md) holds the architecture and [development notes](wiki/development.md), and [PRODUCT.md](PRODUCT.md) the product direction. Report vulnerabilities through the [security policy](SECURITY.md). Everyone taking part follows the [code of conduct](CODE_OF_CONDUCT.md).

## License

[MIT](LICENSE)
