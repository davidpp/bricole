# Working on the Bricole website

This folder contains the Astro marketing site, the hosted-waitlist Worker and the build target for private review and public website artifacts. It is the Bun workspace `@bricole/website`. Install dependencies from the repository root. The [repository instructions](../../AGENTS.md) apply here.

For any work on the landing page itself, start with [DESIGN.md](DESIGN.md) and the map below; frontend work follows the repository's Impeccable and Modern Web Guidance instructions.

## Where to edit

- [src/pages/index.astro](src/pages/index.astro) owns the page order and the head. Each section is a component in [src/components](src/components): Nav, Hero (with HeroStage, the hero's glass stage, which plays the four-step story from `hero-story.ts`), Features (the feature list under the hero; one line in `index.astro` moves it), Operators, Mechanism (what your agent writes, and the handoff), Templates, Examples, Close and Footer. Below the hero, every picture of the product is a crop of a real capture, drawn by [Shot.astro](src/components/Shot.astro) from the table in [src/shots.ts](src/shots.ts); never hand-write markup that imitates the product. The words live in the components; [src/site.ts](src/site.ts) holds the links and the setup prompt.
- The two React islands are [OnboardAgent.tsx](src/components/OnboardAgent.tsx), the pill that copies the setup prompt and opens a popover with it, and [Waitlist.tsx](src/components/Waitlist.tsx), which posts to `/waitlist`. [src/components/ui](src/components/ui) holds the shadcn/ui components (button, input, popover, sonner), themed to the signature.
- [src/styles/global.css](src/styles/global.css) holds the tokens and the shared component layer. [DESIGN.md](DESIGN.md) documents the design system; [branding/signature](branding/signature) is its source.
- [src/scripts](src/scripts) holds the hero story (`hero.ts`: the Anime.js player for the four-step onboarding story on the stage) and the runtime star count and revision receipt (`page.ts`). The marks and the gather play once when reached (`marks.ts` sets `data-seen`), and the position-only section reveals are CSS view timelines in the components and `global.css`; the shared glass, scribble, tape, pen and note classes are in `global.css`. Use the repository's Impeccable and Modern Web Guidance instructions for frontend work and the [Anime.js skill](../../.agents/skills/animejs/SKILL.md) for motion.
- [public/assets](public/assets) holds the self-hosted fonts, the wordmark and favicon, and the crayon rasters (marks, scribbles, tape, notes). Each carries its generation prompt (`impeccable embed-prompt <file> --read`; the WebP scribbles keep theirs in a `.json` sidecar).
- [waitlist.ts](waitlist.ts) handles signups for all three targets. [worker.ts](worker.ts) uses the marketing Worker's D1 database. [review/server.ts](review/server.ts) uses the review artifact's database. [release/server.ts](release/server.ts) stores public signups in the production artifact.

## Run from this directory

| Command | Result |
| --- | --- |
| `bun run dev` | Builds Astro, applies local D1 migrations and serves the Worker at http://localhost:8788. Rebuild after editing Astro source. |
| `bun run typecheck` | Checks Worker TypeScript and the generated Wrangler types. |
| `bun run build` | Writes the marketing site to `dist/` and runs a Wrangler deployment dry-run. |
| `bun run build:review` | Writes the commentable artifact to `review/dist/` using [review/bricole.json](review/bricole.json). |
| `bun run build:website` | Writes the public website artifact to `release/dist/` using [release/bricole.json](release/bricole.json). |
| `bun run shots` | Starts a throwaway local host, seeds it with fictional data and captures the real product into `scripts/captures/` with the Chrome on this machine, then cuts the page's crops. [branding/shots.md](branding/shots.md) says what each image shows. |
| `bun run shots crop` | Cuts the regions in [src/shots.ts](src/shots.ts) out of `scripts/captures/` and writes them as WebP into `public/assets/shots/`, the only capture files the site serves. |

The public website ships [public/setup.md](public/setup.md) and accepts anonymous form submissions at `POST /waitlist`. Publish it to its dedicated production artifact using the [publishing guide](../docs/content/docs/publishing.mdx#update-an-existing-artifact).

The review build injects passage comments, keeps resource URLs relative for pinned revisions and ships [review/public/setup.md](review/public/setup.md) as its agent handoff. The marketing build ships [public/setup.md](public/setup.md). When changing setup copy, confirm each built page contains the intended handoff. Test signups with fictional addresses.

Publishing to the private review follows [Develop Bricole from a checkout](../../wiki/development.md#preview-the-manual-and-the-website). Public deployment and artifact publication follow the repository’s authorization rules.
