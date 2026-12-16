# Bricole manual

From the repository root, run `bun run docs:dev` and open the printed address at `/docs/`. Run `bun run docs:build` to generate the static site in `sites/docs/dist`. The build generates HTML, a local search index and Markdown copies from `content/docs`. To publish the build on Bricole, follow the [manual release guide](RELEASE.md).

The Astro reader comes from the official generator, `npx create-fumadocs-app@16.3.14 sites/docs --template astro --pm bun --no-git --yes`. The workspace pins Fumadocs Core and Base UI at 16.19.11 and the Astro integration at 0.3.2. Check the [upstream upgrade guide](https://www.fumadocs.dev/docs/astro/upgrade) before changing those pins.
