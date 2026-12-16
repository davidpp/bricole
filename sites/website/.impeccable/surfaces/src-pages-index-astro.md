---
version: 1
slug: "src-pages-index-astro"
primary_target: "src/pages/index.astro"
related_targets: []
---

# bricole.app landing

Scope: the public landing page at bricole.app. Mode: Persuade. This is a from-scratch redesign (November 27, 2026). The previous page is evidence and anti-reference only; see the critique snapshot in .impeccable/critique/.

Audience: engineering and platform leads at teams that build with several agent harnesses. Job: understand that Bricole hosts any artifact, from a one-page finding to a full app, in their own Cloudflare account, for every agent, and copy the agent setup prompt. Proof and content: the page's own copy, in `src/components`. Constraints: the page sells the product vision, not today's build (decided November 30 and December 3, 2026); white-oriented; artifact is the noun.

History: a Breadboard world was chosen from the direction round, then withdrawn the same day: "I don't like the breadboard … I prefer going back to bricolage / kid for small highlight. If we are not sure, let's not go against a big theme yet." Build path: code-led, so that real components, not image comps, are judged.

## Direction contract

THESIS: A real startup page for an infrastructure product, white and precise, with bricolage as its personality (November 27, 2026: "okay in a boring way … bring back (or create new) bricolage like effect … can also use glass effects and animations"). Crayon colour shows under frosted glass, tape holds the frames down, and a child's crayon and an annotator's pen mark up the product UI, pointing at what matters. The page refuses a governing metaphor, a coloured band for each section, and the cream paper-craft look.

OWN-WORLD: The ground is white, the ink near-black, with one brand accent. The display face is a grotesk with a point of view, outside the default list; body and controls are a workhorse sans; product detail is set in mono. shadcn/ui components are restyled to the tokens. The play lives in two hands. The crayon, in kid colours (wax red, crayon blue, yellow, green), makes generated rasters: scribbled colouring-in behind glass, masking tape, handwritten notes, a circle, an arrow and an underline. The blue pen makes SVG geometry: arrows, rings and wavy underlines. Each viewport holds several marks, and each one points at UI. Glass appears only over crayon colour. Motion: one choreographed hero entrance, a live hero list, scroll-linked draw-ins and a distinct reveal for each section, all settled under reduced motion.

STORY: The visitor learns that Bricole handles the boring half of every artifact, that every agent can publish to it, and that it runs in their own Cloudflare account. Then come operator benefits, primitives (a regular web app with the boring layer around it), templates, and examples. Then they copy the agent setup prompt.

FIRST VIEWPORT: Nav with the red-dot wordmark, Docs, Templates, Changelog, GitHub with its live star count, and the compact "Onboard your agent" pill. Left: a large H1 and the capability-first sub, then the "Onboard your agent to Bricole" pill with the Claude Code, Codex, Cursor and OpenCode marks, and Star on GitHub as a text link. Right, at about 58% of the width: the team's artifact list on its own host, tools.example.com, in real HTML: four artifacts of different kinds, each with who last published it, its revision and who can open it. The list is a glass pane over a warm crayon scribble, taped at two corners. Its rows take turns republishing (the revision ticks up and avatars join the address bar), with a pause button. The yellow underline draws in under the domain, and a pen arrow and the note "any agent, one host" point at the agent column. No single app leads anything before the examples section. On a phone the list stacks below the CTA and at least half of it shows in the first viewport.

FORM: Category standard executed at full craft, with a pinned accent. seed: none (pinned). "back to bricolage / kid for small highlight … let's not go against a big theme yet" (November 27, 2026). The first surface is pinned by the approved page plan: "Hero visual: the team's artifact list on its own host (four kinds, four agents), with one crayon underline under the domain". References for the craft bar: Notion Developers, FigJam, Photon, Vercel.

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
