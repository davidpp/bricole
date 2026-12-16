# Working in Bricole

Use **Bricole** in product copy and documentation; its domain is `bricole.app`. In commands and configuration, use the identifiers the implementation expects, including `BRICOLE_URL`.

Start at the [wiki index](wiki/README.md). [PRODUCT.md](PRODUCT.md) records intent. Read the [architecture page](wiki/architecture.md) before assuming a runtime or framework. [How we build Bricole](wiki/engineering.md) holds the stack departures, data rules and verification gate. [Coding principles](CODING_PRINCIPLE.md) say how those rules apply to the code.

**Platform architecture**

- Each artifact is a deployable bundle carrying its own UI, server code, data and tools.
- The platform core (`apps/host`, `packages/protocol`, `packages/sdk`, `packages/shell`) supplies only primitives: publish and rollback, identity and grants, comments, operations, the runtime.
- Apps are templates on top (`templates/*`). The collaborative document is one of them.

A concept only one app needs belongs in a template, never in the core. The gate checks what imports and words can show: `bun run deps` holds [the import rules](.fallowrc.json), so no core package imports a template or a document renderer, and `bun run principle` refuses a document concept or a template's word in a core file. A feature under a generic name that serves only one app passes both; review catches it.

When a change affects a documented promise or observable behavior, follow the [wiki maintenance guide](wiki/maintenance.md).

Code never cites documentation. A comment states its own reason in a sentence, and a rule that matters is enforced by a test or a check rather than a link to prose. Documentation may point at code, because the code is the truth. A stale document is worse than none: when behavior changes, update the page that describes it in the same change, or delete it.

**Limits for every agent.**

- If `AGENTS.local.md` exists, read it. It holds your own installations, permissions and way of working, is ignored by git, and wins over this file for them.
- Use fictional data with real clients for integration evidence. Keep private personal data out of this project. Credentials never go in URLs, documents or logs.
- Ask before anything public that is hard to undo, such as an npm publish, or anything that writes to someone else's account.
- Agents cannot press keys, click menus or drive a GUI. Name browser and GUI checks as manual checks from the start; do not try to script them.
- Before changing user-level configuration (a harness's MCP config, a dotfile), record the original, and restore it before finishing. It belongs to the person, not the repo.

Use the [Impeccable](https://github.com/pbakaus/impeccable) skill for any front-end design work: the shell, the comment panel, a template's UI, CSS, layout, interaction or user-facing copy.

Host pages draw every shared component from `apps/host/src/edge/shell/ui/` (tokens, layers and one render function per component, described in [DESIGN.md](DESIGN.md)); `bun run check` fails on a component class outside it, an unknown token, or a raw colour or length, and `bun run test` on a class no rule styles.

For host and template frontend changes, use the project-local [Modern Web Guidance skill](.agents/skills/modern-web-guidance/SKILL.md) alongside Impeccable, and check first paint and reload behavior: no background or theme flash, no controls arriving above visible content, no rows moving when fonts or scripts arrive. The skill is vendored from [GoogleChrome/modern-web-guidance at 2b4aa13](https://github.com/GoogleChrome/modern-web-guidance/tree/2b4aa13a72dd47cd135b06ce5abfccd92e19b24f/skills/modern-web-guidance).

For People's UI SDK components and agent bridge (`@ui-sdk/web` in `packages/shell/src/admin/people.ts`), use the project-local [ui-sdk skill](.agents/skills/ui-sdk/SKILL.md) alongside Impeccable. The skill follows upstream; the docs in the installed package (`packages/shell/node_modules/@ui-sdk/web/docs`) match the pinned version and win where they differ.

For motion on the Astro landing page, use the project-local [Anime.js skill](.agents/skills/animejs/SKILL.md) alongside Impeccable and Modern Web Guidance. It covers illustrated timelines, playback controls and reduced-motion states.
