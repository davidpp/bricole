# Bricole templates

Choose a starting point for a new artifact. Each folder contains the source, an MIT license and a `SKILL.md` with instructions for your agent.

| Template                | Start here if you want                                            | Agent guide                       |
| ----------------------- | ----------------------------------------------------------------- | --------------------------------- |
| [`docs`](./docs/)       | A document for shared writing, comments, suggestions and briefs   | [Docs](./docs/SKILL.md)           |
| [`mockup`](./mockup/)   | An HTML prototype with comments on text and controls              | [Mockup](./mockup/SKILL.md)       |
| [`blank`](./blank/)     | An empty React app with TypeScript, Vite and passage comments     | [Blank app](./blank/SKILL.md)     |
| [`starter`](./starter/) | A working React todo list with SQLite, live updates and MCP tools | [App starter](./starter/SKILL.md) |
| [`board`](./board/)     | A shared team board with owners, status and comments on each item | [Team board](./board/SKILL.md)    |

## Copy a template

With [Bun](https://bun.sh) 1.4.4 or later and Git installed, run this in a folder where you want to create `my-app`. Replace `blank` with any name above.

```sh
bun create bricole@latest my-app --template blank --from https://github.com/davidpp/bricole.git --ref main
cd my-app
bun install
bun run build
```

For `blank`, run `bun run dev` and edit `src/App.tsx` to preview changes locally. To share your work, [publish to a Bricole host](https://docs.bricole.app/docs/first-artifact/#send-it-to-your-host).

## Reference the catalog

Read [index.json](./index.json) for the template names, paths, tags and versions, or list the current templates from GitHub.

```sh
bun create bricole@latest --list --from https://github.com/davidpp/bricole.git --ref main
```

Add `--json` for machine-readable output. Without `--from` and `--ref`, the published creator uses the snapshot bundled with its release.

To copy the same template revision again, replace `main` with the full `copiedFrom.commit` value in your project's `template.json`. For [updates to an existing project](https://docs.bricole.app/docs/cli-reference/#update-an-existing-project), keep your source and its `.bricole/artifact.json` link.
