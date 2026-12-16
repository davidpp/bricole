# Contributing to Bricole

## Run a local host

Install [mise](https://mise.jdx.dev/) and activate it in your shell. From the root of a trusted checkout, install the pinned tools and workspace dependencies.

```sh
mise install
bun install --frozen-lockfile
cp -n apps/host/.dev.vars.example apps/host/.dev.vars
```

For a new local configuration, follow the instructions in the example to generate an operator token. Keep it in the ignored `.dev.vars` file. Start the host with HTTPS so the browser can use its session cookies.

```sh
bun run dev --local-protocol https
```

Or let `bun run demo` set up `.dev.vars` and start the host in one command. It also creates a fictional creator and prints a sign-in link and a token, as the [README](README.md#try-it-locally) shows.

Open `/healthz` at the address `bun run dev` prints. Expect a browser warning for Wrangler’s self-signed localhost certificate. Follow [Publish the brief to the local host](wiki/development.md#publish-the-brief-to-the-local-host) to create fictional actors and sign in at `/auth/dev`. Use fictional artifacts when testing. Keep private data and credentials out of issues, documents and logs.

## Propose a change

For a bug, open an issue with steps someone else can run. For a feature, describe the problem and who encounters it. Report vulnerabilities through the [security policy](SECURITY.md).

The [architecture page](wiki/architecture.md) describes the workspaces. Read the [repository instructions](AGENTS.md) and [coding principles](CODING_PRINCIPLE.md) before changing them. Host interface changes also follow the [design system](DESIGN.md).

Keep each pull request focused on one change. Describe what someone can now do, how you verified it and what still needs a manual check. Lefthook runs the first two commands on commit. Run the build before submitting.

```sh
bun run check
bun run test
bun run build
```

A change someone outside the repository would notice, in a published package, the host or the operator, carries a changeset in the same commit. Run `bun run changeset`, pick the packages and the bump, and write one or two sentences an app author or operator would read. Say "rollback floor" when the change adds a storage migration, changes a Durable Object class or adds a manifest field. [Releases](wiki/engineering.md#releases) says how changesets become versions.

By contributing, you agree to license your contribution under Bricole’s [MIT license](LICENSE).
