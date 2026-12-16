---
name: Bricole
description: The public landing page for Bricole, the open-source host for artifacts made with agents. A white, precise startup page whose personality is bricolage. Crayon colour shows under frosted glass, tape holds the frames down, and crayon and pen marks annotate the product UI.
colors:
  paper: "#ffffff"
  wash: "#f6f7f8"
  rule: "#e4e5e8"
  rule-strong: "#cfd1d6"
  ink: "#15171a"
  ink-2: "#50555c"
  ink-hover: "#2b2e33"
  mute: "#8b9098"
  bench: "#17613f"
  crayon-yellow: "#f5bc0b"
  pen: "#2d5bd0"
  wax-red: "#c8372d"
  destructive: "#a8322b"
typography:
  display-1:
    fontFamily: "Funnel Display, ui-sans-serif, system-ui, sans-serif"
    fontSize: "clamp(2.125rem, 0.6rem + 4.4vw, 4.25rem)"
    fontWeight: 650
    lineHeight: 1.02
    letterSpacing: "-0.035em"
  display-2:
    fontFamily: "Funnel Display, ui-sans-serif, system-ui, sans-serif"
    fontSize: "clamp(2rem, 1.45rem + 2vw, 3.125rem)"
    fontWeight: 650
    lineHeight: 1.04
    letterSpacing: "-0.03em"
  display-3:
    fontFamily: "Funnel Display, ui-sans-serif, system-ui, sans-serif"
    fontSize: "1.375rem"
    fontWeight: 600
    lineHeight: 1.15
    letterSpacing: "-0.02em"
  quote:
    fontFamily: "Funnel Display, ui-sans-serif, system-ui, sans-serif"
    fontSize: "1.25rem"
    fontWeight: 500
    lineHeight: 1.4
    letterSpacing: "-0.01em"
  lead:
    fontFamily: "Funnel Sans, ui-sans-serif, system-ui, sans-serif"
    fontSize: "1.125rem"
    fontWeight: 400
    lineHeight: 1.625
  body:
    fontFamily: "Funnel Sans, ui-sans-serif, system-ui, sans-serif"
    fontSize: "1rem"
    fontWeight: 400
    lineHeight: 1.65
  body-sm:
    fontFamily: "Funnel Sans, ui-sans-serif, system-ui, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 400
    lineHeight: 1.5
  label:
    fontFamily: "Funnel Sans, ui-sans-serif, system-ui, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 500
    lineHeight: 1
    letterSpacing: "0.005em"
  caption:
    fontFamily: "Funnel Sans, ui-sans-serif, system-ui, sans-serif"
    fontSize: "0.75rem"
    fontWeight: 400
    lineHeight: 1.4
  mono:
    fontFamily: "Fragment Mono, ui-monospace, SF Mono, Menlo, monospace"
    fontSize: "0.8125rem"
    fontWeight: 400
    lineHeight: 1.7
  mono-label:
    fontFamily: "Fragment Mono, ui-monospace, SF Mono, Menlo, monospace"
    fontSize: "0.75rem"
    fontWeight: 400
    lineHeight: 1
rounded:
  hairline: "2px"
  xs: "4px"
  sm: "6px"
  md: "8px"
  code: "10px"
  lg: "12px"
  frame: "14px"
  panel: "16px"
  full: "999px"
spacing:
  gutter: "16px"
  gutter-md: "40px"
  container: "1200px"
  band: "80px"
  band-lg: "112px"
  band-foot: "40px"
  block-gap: "64px"
  block-gap-lg: "80px"
  block-rule-pad: "40px"
components:
  button-primary:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.paper}"
    typography: "{typography.label}"
    rounded: "{rounded.md}"
    padding: "0 16px"
    height: "40px"
  button-primary-hover:
    backgroundColor: "{colors.ink-hover}"
  button-secondary:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    typography: "{typography.label}"
    rounded: "{rounded.md}"
    padding: "0 16px"
    height: "40px"
  button-secondary-hover:
    backgroundColor: "{colors.wash}"
  button-ghost:
    backgroundColor: "transparent"
    textColor: "{colors.ink}"
    rounded: "{rounded.md}"
    padding: "0 16px"
    height: "40px"
  button-ghost-hover:
    backgroundColor: "{colors.wash}"
  button-sm:
    padding: "0 12px"
    height: "32px"
  button-lg:
    padding: "0 20px"
    height: "44px"
  pill:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    rounded: "{rounded.full}"
    padding: "0 22px"
    height: "52px"
  pill-ink:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.paper}"
    rounded: "{rounded.full}"
    padding: "0 22px"
    height: "52px"
  pill-compact:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    rounded: "{rounded.full}"
    padding: "0 14px"
    height: "36px"
  input:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    rounded: "{rounded.md}"
    padding: "0 12px"
    height: "40px"
  nav-link:
    textColor: "{colors.ink-2}"
    typography: "{typography.label}"
    rounded: "{rounded.sm}"
    padding: "0 10px"
    height: "32px"
  nav-link-hover:
    backgroundColor: "{colors.wash}"
    textColor: "{colors.ink}"
  link:
    textColor: "{colors.bench}"
  code-frame:
    backgroundColor: "{colors.wash}"
    textColor: "{colors.ink}"
    typography: "{typography.mono}"
    rounded: "{rounded.code}"
    padding: "14px 16px"
  artifact-frame:
    backgroundColor: "{colors.paper}"
    rounded: "{rounded.frame}"
  product-capture:
    backgroundColor: "{colors.paper}"
    rounded: "{rounded.frame}"
  artifact-bar:
    backgroundColor: "{colors.wash}"
    textColor: "{colors.ink-2}"
    typography: "{typography.mono-label}"
    padding: "10px 14px"
    height: "40px"
  kind-chip:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink-2}"
    typography: "{typography.caption}"
    rounded: "{rounded.full}"
    padding: "3px 8px"
  avatar:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.paper}"
    rounded: "{rounded.full}"
    size: "24px"
  toast:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.paper}"
    rounded: "{rounded.code}"
---

# Design System: Bricole

## Overview

**Creative North Star: "A Child's Hand on Crisp Product UI"**

This is a real startup page for an infrastructure product: a white ground, near-black ink, one green accent and nothing that competes with the software it depicts. Below the hero, every product moment is a capture of the real product (the host's library, an artifact's people, the comment panel, the templates and the example artifacts), cropped to the panel that proves the sentence beside it, the way Ramp Glass pairs text with edited screenshots. Only the hero's stage is drawn in HTML, framed the way the Bricole shell frames an artifact: its address in a wash bar, then the app. The page is quiet by construction. Sections are separated by a hairline rule and a fixed rhythm, type does the hierarchy, and depth is a soft lift reserved for the frames that stand for running software.

The personality is bricolage, and two hands make it. A child's wax crayon supplies colour and handwriting: scribbled colouring-in under frosted glass, masking tape holding frames down, handwritten margin notes, and the underline, arrow and circle. These are generated rasters with real alpha. An annotator's blue pen supplies crisp SVG linework, such as an arrow, a ring or a wavy underline. Every mark points at a piece of product UI, and a viewport usually holds several. The page still refuses a governing metaphor, a coloured band per section, and the cream paper-craft look of Bricole's earlier identity. The ground stays white.

The display face is Funnel Display at 650: an engineered grotesk with ink traps that reads precise first and friendly second. Body and controls are Funnel Sans from the same family, so the buttons and headlines share proportions. Product detail (addresses, revisions, code, prompts) is set in Fragment Mono. The page is light only.

**Key Characteristics:**
- White ground, near-black ink, Bench green as the single accent.
- One type family for display and controls; mono for anything a machine would print.
- Below the hero, cropped captures of the real product with fictional data; the hero's stage alone is drawn in HTML inside shell-style artifact frames.
- Hairline rules and a fixed vertical rhythm separate sections; no coloured bands.
- Crayon and pen marks that annotate real UI, several per viewport, each pointing at something.
- Frosted glass only where colour sits behind it: the hero's stage tray (over a CSS glow), the setup prompt, the nav and the popover.
- One hero story in four steps, played once when the stage is reached, plus scroll-linked marks and reveals, all settled under reduced motion.

## Colors

A near-monochrome cool-grey palette with one small dose of the old forest green, plus crayon colours that live only inside the raster marks.

### Primary
- **Bench Green** (#17613f): the one accent. It carries links, the focus ring, the text caret, the "revised" notice and the code keyword colour. It sits at 7.45:1 on white and holds white text too. It is never a fill for large surfaces and never the primary button.

### Neutral
- **Paper** (#ffffff): the page ground, frame interiors, secondary buttons, the onboarding pill and inputs.
- **Wash** (#f6f7f8): hover tint for ghost and secondary controls, the code-frame ground, the artifact address bar and small chips.
- **Rule** (#e4e5e8): every hairline: section tops, row dividers, frame borders.
- **Rule Strong** (#cfd1d6): borders that must read as a control edge: the pill, secondary buttons, the input, kind chips, tick boxes, underline colour on muted links, and the scrollbar thumb.
- **Ink** (#15171a): all primary text, the primary button, the avatar disc, the toast ground. 17.96:1 on white.
- **Ink 2** (#50555c): secondary text, captions, table headers, nav links at rest, mono labels. 7.51:1 on white, 7.00:1 on wash, the lowest body-text pairing on the page.
- **Ink Hover** (#2b2e33): the primary button's and the ink pill's hover tint and nothing else.
- **Mute** (#8b9098): the hero headline's comparison clause ("like Claude’s," and its reel variants). It is 3.3:1 on white, so it only ever carries large display type.

### Crayon and mark colours
- **Crayon Yellow** (#f5bc0b): the yellow underline mark, and the only crayon colour with a CSS token. Outside the PNG it appears only as text selection (`color-mix` at 45% into white, ink text). Never text, never a border.
- **Wax Red** (#c8372d): the dot on the wordmark's "i" and on the favicon "b", baked into `public/assets/wordmark.svg` and `mark.svg`. It is the same hand as the red crayon circle.
- **Crayon green and crayon blue** live inside the rasters: the arrow, the scribbles and the margin notes. They have no tokens.
- **Pen** (#2d5bd0): the annotator's linework (SVG strokes and the wavy underline). It is 5.6:1 on white. It is never text, a control or a fill.
- **Destructive** (#a8322b): the invalid-input border, inherited from the shadcn role map. It is a state colour, not a brand colour.
- **Third-party marks**: the onboarding pill and the host list draw harness logos from simple-icons. Claude Code keeps its own spark colour; Codex, Cursor and OpenCode render in ink. These colours belong to their owners and do not extend the palette.

### Named Rules
**The One Accent Rule.** Bench green is the only chromatic interface colour. It marks interaction and liveness (links, focus, `Live`, a checked box), and its scarcity is what makes it read as the brand.

**The Ink Button Rule.** The primary button is ink, not green. Green carries links, focus and the `Live` state; the button carries contrast.

**The Wax Stays in the Wax Rule.** Crayon colours appear inside the crayon rasters, the colour they lay behind glass, and the wordmark dot. They never colour interface text, borders, controls or icons.

## Typography

**Display Font:** Funnel Display (with ui-sans-serif, system-ui)
**Body Font:** Funnel Sans (with ui-sans-serif, system-ui)
**Label/Mono Font:** Fragment Mono (with ui-monospace, SF Mono, Menlo)

**Character:** One engineered grotesk family for headlines and controls, so the page reads as a single voice; Fragment Mono for anything the product itself would print. All three are self-hosted Latin-subset WOFF2 under the OFL, with the two Funnel faces preloaded and `font-size-adjust: from-font` on the body.

### Hierarchy
- **Display 1** (650, `clamp(2.125rem, 0.6rem + 4.4vw, 4.25rem)`, about 68px at desktop, `min(8.6vw, (100vw - 2rem) / 12, 3.25rem)` below 53.75rem, line-height 1.02, -0.035em): the hero H1 only, centered in three explicit lines that never wrap, "Artifacts, like Claude’s," / "on your own domain," / "for any agent." (below 53.75rem the size is also capped at a twelfth of the column so the widest line fits), with the four agents' marks under them as tilted paper tiles. The comparison clause is Mute, the rest ink; the yellow crayon underline (106% wide, 0.2em below the baseline) sits under "your own domain". With motion allowed, the first line is a reel of aria-hidden variants stacked in one grid cell, so the line keeps its widest variant's width; the static Claude line stays as the H1's visually hidden accessible name.
- **Display 2** (650, `clamp(2rem, 1.45rem + 2vw, 3.125rem)`, 1.04, -0.03em): one per section, the section's H2.
- **Display 3** (600, 1.375rem, 1.15, -0.02em): block headings inside a section ("Any harness", "Safe to run").
- **Quote** (Funnel Display 500, 1.25rem, 1.4, -0.01em): the maintainer's signed line in the close, and only there.
- **Lead** (400, 1.125rem, about 1.625): the paragraph under a Display 1 or 2, in ink 2, 36–40rem wide.
- **Body** (400, 1rem, 1.65): block copy in ink 2, capped at 34rem.
- **Body small** (400, 0.875rem, 1.5): table rows, list rows, status lines inside frames.
- **Label** (500, 0.875rem, line-height 1, +0.005em): buttons, nav links, the compact pill. The full pill is 500 at 1.125rem.
- **Caption** (400, 0.75rem): table headers, kind chips.
- **Mono** (Fragment Mono, 0.8125rem, 1.7): code frames and revision numbers, tabular. The setup prompt in the close runs larger at 0.9375rem.
- **Mono label** (Fragment Mono, 0.75rem, 1): the artifact address bar, file names above code, the prompt frame's label.

Headings balance (`text-wrap: balance`); paragraphs use `text-wrap: pretty`. Code turns ligatures off. Live numbers (stars, revisions) use tabular figures.

### Named Rules
**The Same Family Rule.** Headlines and controls come from the Funnel family, so a button beside a headline looks like it belongs to it. Do not introduce a second sans.

**The Machine Prints Mono Rule.** Addresses, revisions, file names, commands and prompts are Fragment Mono. Marketing prose is never mono.

## Layout

A single 1200px container with 16px gutters on a phone and 40px from the `md` breakpoint (48rem). The page is a stack of sections; each is a `.band`: a 1px rule on top and 80px of padding above and below, 112px from 64rem. The footer uses the same rule with 40px padding.

Inside a section, blocks follow a 5:7 split from 60rem (copy left, product UI right), separated by 64px (80px from 60rem) and a further 1px rule with 40px above the block. Column gaps are 24px stacked and 64px side by side. The hero is centered: the H1, the sub (45rem), the ink pill beside Star on GitHub and the helper line, then a full-width glass stage cut off by the fold. The nav is a 64px sticky bar on paper with a bottom rule.

Measured widths carry the reading rhythm: three explicit lines for the H1, 36–45rem for leads, 34rem for body. The hero stage is a 560px tray (520px on a phone) with 28px corners that clips what it holds. The board, `min(580px, 48cqw)` wide, sits in the middle. The people's cards take the side columns beside it (`--side`, at least 240px): Sam's and Jonas's terminals on the left, Lena's thread on the right. In step 4 the board steps back to the left with its Share popover, and Larkspur's view (`min(520px, 44cqw)`) takes the right. The step rail sits under the tray. Below 53.75rem the rail moves above the tray with short labels, the cards overlay the board's lower half, the popover is dropped and Larkspur's view fills the tray.

## Elevation & Depth

The page is flat. Depth appears only where the page depicts running software or a control that floats, and then as a soft, low-contrast lift tinted with ink, never a hard or offset shadow.

### Shadow Vocabulary
- **Frame lift** (`box-shadow: 0 1px 2px rgb(21 23 26 / 0.04), 0 12px 32px -12px rgb(21 23 26 / 0.12)`): artifact frames and the setup-prompt frame.
- **Card lift** (`box-shadow: 0 8px 24px -12px rgb(21 23 26 / 0.16)`): a floating card inside an illustration (the hero's thread card).
- **Control edge** (`box-shadow: 0 1px 2px rgb(21 23 26 / 0.05)`): secondary buttons and inputs at rest.
- **Pill hover** (`box-shadow: 0 6px 18px -8px rgb(21 23 26 / 0.28)`): the onboarding pill on hover and while its popover is open.
- **Popover** (`box-shadow: 0 0 0 1px var(--rule), 0 12px 32px -12px rgb(21 23 26 / 0.24)`): the onboarding popover.
- **Focus ring** (`box-shadow: 0 0 0 2px var(--paper), 0 0 0 4px var(--bench)`): two rings, paper then green, on buttons, the pill and the input. Everything else gets a 2px Bench outline at 2px offset.

- **Glass** (`.glass`): `rgb(255 255 255 / 0.74)`, `backdrop-filter: blur(22px) saturate(1.7)`, a white 80% hairline, an inset top highlight and `0 28px 56px -24px rgb(21 23 26 / 0.3)`. It is used on the setup prompt, over the warm scribble. The hero's stage tray is a thinner glass (46% to 22% white, 24px blur, a white inner hairline) over a blurred cool-to-warm CSS glow of four radial fields (pen blue, violet, orange and crayon yellow), masked at every edge. The nav (72% white, 16px blur) and the onboarding popover (80% white, 16px blur, set with utilities so they outrank shadcn’s `bg-popover`) use lighter versions of it.

### Named Rules
**The Glass Needs Colour Rule.** A pane is frosted only when crayon colour sits behind it. Its opacity keeps ink 2 at 4.5:1 or better over the most saturated scribble.

**The Lift Means Software Rule.** A surface casts a shadow only if it stands for a running artifact or a floating control. Section blocks, copy and panels stay flat and use a rule or wash instead.

## Shapes

Gently rounded rectangles, with radius growing with the size of the surface: 2–4px on tiny glyph boxes (file-tree icons, tick boxes), 6px on nav links and small in-frame controls, 8px on buttons and inputs, 10px on code frames and toasts, 12px on the popover and floating cards, 14px on artifact frames and the prompt frame, 16px on the one wash panel. Fully round (999px) is reserved for the onboarding pill, kind chips, counters, status dots and avatars. Every border is a 1px hairline in rule or rule strong. Frames clip their content (`overflow: hidden`) so the wash address bar meets the rounded corner cleanly.

## Components

### Buttons
Calm and exact: the button looks like product chrome, not a marketing CTA.
- **Shape:** gently rounded (8px), 1px border slot always present.
- **Sizes:** 32px (`btn-sm`, 12px padding, 0.8125rem), 40px (default, 16px padding, 0.875rem), 44px (`btn-lg`, 20px padding, 0.9375rem). Icons are 16px with an 8px gap.
- **Primary:** ink ground, paper text; hover tints to ink hover.
- **Secondary:** paper ground, rule-strong border, the control-edge shadow; hover fills with wash.
- **Ghost:** transparent; hover fills with wash.
- **Transitions:** background, border, colour and shadow at 120ms ease-out.
- **Focus:** the two-ring focus (paper, then Bench green). **Disabled:** 45% opacity, no pointer events.
- The shadcn `Button` maps `default`, `outline` and `ghost` onto these classes; the `.btn` layer in `global.css` is the source.

### The Onboarding Pill
The page's primary call to action: one pill reading "Deploy Bricole to your Cloudflare", followed inline by the Claude Code, Codex, Cursor and OpenCode marks at 18px. In the hero it is the ink pill (`tone="ink"`, `.pill-ink`): an ink ground with paper text, the marks in 86% paper behind a 22% paper hairline, and a deeper ink lift that grows on hover. In the nav and the close it stays white.
- **Shape:** fully round, 52px tall, 22px side padding, 12px gap, 1px rule-strong border, Funnel Sans 500 at 1.125rem.
- **Hover and open:** the border darkens to ink 2 and the pill-hover shadow appears, at 160ms ease-out.
- **Compact:** 36px, 14px padding, 0.875rem, labelled "Deploy Bricole"; it sits in the nav, and its harness marks hide below `md`.
- **Narrow phones** (under 26rem): 16px padding, 8px gap, 1rem, 16px marks.
- **Behaviour:** server-rendered as a link to the setup prompt; once hydrated it copies the prompt, raises a toast and opens a popover (paper, 12px radius, popover shadow, 24rem max) showing the prompt in mono and a link to the setup guide.

### Code Frames
- **Style:** wash ground, 1px rule border, 10px radius, 14px × 16px padding, Fragment Mono 0.8125rem at 1.7.
- **Overflow:** scrolls sideways rather than wrapping a URL; command lists may opt into `pre-wrap` with a 2ch hanging indent.
- **Colour:** ink by default, ink 2 for elided or comment text, Bench green for the command keyword. No other syntax colours.
- A mono-label file name may sit 8px above the frame.

### Artifact Frames
How the Bricole shell frames an artifact: its address, then the app.
- **Frame:** paper, 1px rule border, 14px radius, clipped, the frame-lift shadow.
- **Address bar:** at least 40px, 10px × 14px padding, wash ground, bottom rule, mono label in ink 2 with a 12px lock glyph; the address itself is ink and ellipsises.
- **Content:** real HTML at product density: 14px × 20px rows separated by rules, body-small text, 600 for the row title, round kind chips with a rule-strong border, 24px ink avatars with a paper ring, tabular mono revisions.
- Every artifact frame carries made-up data (`tools.example.com`, `art-7k2m.tools.example.com`, the hero's `art-q4hn.tools.example.com`). The page never labels it as fictional or as an example: no marketing page does.
- The hero's stage is the only artifact frame drawn in HTML; the folds below it use product captures.
- **Hero stage** (`HeroStage.astro`, `hero-story.ts`). Larkspur's onboarding board is a paper page: title, three people and a mono revision chip, then In progress, To do and Done groups whose rows carry a title, an owner and a status pill; a done row may carry a muted note. The terminals are ink cards in Fragment Mono with the agent's mark, a typed prompt and ticked tool lines. Lena's thread is a paper card with the card lift; Jonas's reply closes with a Bench "Resolved". The Share popover holds a Bench switch, a password field and an expiry. Larkspur's view is the same board without owners, under a "Password protected · View only" bar, and the pen rings the row Jonas's agent closed. The markup is the settled step 4.

### Product Captures
A crop of a real capture (`Shot.astro`, `.shot` in `global.css`). One claim per capture: the crop is the panel that proves the sentence beside it.
- **Source:** `bun run shots` captures the product on a throwaway local host with fictional data into `scripts/captures/` (1440×900 at 2x, never served). `src/shots.ts` names each crop's capture and region, and `bun run shots crop` writes it to `public/assets/shots/` as WebP at 480, 800 and the capture's own 2x width, through the same headless Chrome. Change a crop by editing its region and rerunning the crop.
- **Editing is cropping:** a crop leaves out what must not ship (the local host's `https://localhost:<port>` address, `tok_` IDs). Nothing in a capture is repainted, retouched or covered.
- **Frame:** paper, 1px rule border, 14px radius, clipped, the frame lift. A crop that is already one of the product's own cards (`bare`: the Share card's people, Connect an agent) drops the frame and keeps the card's own edges and lift.
- **Fade:** where a crop cuts through the product's layout, that edge dissolves into the page over 64px (24px on a bare card) with a mask, never a hard cut. A mask also clips the lift, so a faded frame keeps only its border.
- **Size:** never shown above the capture's own CSS size; the 2x pixels cover retina. A wide crop that would fall below reading size on a phone names a tighter crop of the same screen (`narrow`, served under 40rem through `<picture>`).
- **Annotation:** at most one per capture, from the existing pen and crayon set, placed in the crop's own proportions so it stays on its target at every width. Today only the handoff's notice carries one (a pen ring).
- **Serving:** explicit width and height from the region, `loading="lazy"`, `decoding="async"`, `sizes` from the column, and alt text saying what the screen shows. URLs are relative (`assets/shots/…`), because the review build rewrites an `img` src for pinned revisions but not a `srcset`.
- **Captions:** never "fictional data", "example" or any other disclaimer on a capture or a fold (decided December 3, 2026).

### Bands
- Each section is a `.band`: 1px rule on top, 80px vertical padding (112px from 64rem). The footer is a `.band-foot` (40px).
- Sections are never distinguished by a background colour.
- **Section 1b, the feature list** (`Features.astro`): directly under the hero, the H2 and then the twelve feature items as a `ul` of `h3` and one line. Three columns from 64rem, two from 40rem, one below. Each item sits under a 1px rule with 20px above it (16px on a phone); the title is Funnel Display 600 at 1.0625rem in ink, the line body-small (0.9375rem, 1.55) in ink 2. Column gaps are 40px, 64px from 64rem. It is the page's quiet fold: no frame, no glass, no mark. It takes no props and nothing outside it styles it, so it moves by moving its line in `index.astro`.
- **Section 3, what your agent writes** (`Mechanism.astro`): the H2 and deck, then one 5:7 block from 60rem, the file tree and its body on the left and the `bricole.json` and migration frames on the right, then the handoff under it on the same 5:7 grid: the comment panel captured after an agent published r4 while the reader had r3 open, its "Revised since you opened it" notice ringed by the pen, beside the caption.
- **Architecture fold** (`Architecture.astro`). The hero’s four tilted agent tiles feed a host Worker carrying the Bricole mark. The blue crayon note “any agent, one host” sits beside that connection. Masking tape holds the stack of artifact sheets together. The lead underlines “per artifact” in yellow wax. Solid request wires and a dashed WebSocket return keep their distinct shapes in both layouts.
- **Section 2, operator advantages** (`Operators.astro`): three 5:7 blocks under rules (`.block-row`, shared in `global.css`). Any agent keeps the commands in a code frame. Your data keeps the three mono scraps and the crayon arrow, which now point at a capture of the host's library, taped down. Safe to run shows the Share card's people with their roles, then the receipt.
- **Section 4, templates** (`Templates.astro`) shows a team’s `SKILL.md` with its rule underlined by the pen. The three taped 4:3 captures each have a linked template name and one line of description. The remaining templates and the setup guide appear as text links below. Each template name opens its source folder on GitHub.
- **Section 5, examples** (`Examples.astro`): the heading, then one `.block-row` per example, the name, template and line on the left and a capture of the artifact on the right.

### Inputs
- **Style:** 40px, paper ground, 1px rule-strong border, 8px radius, 12px padding, 0.9375rem ink text, ink-2 placeholder, control-edge shadow.
- **Hover:** border darkens to ink 2. **Focus:** border turns Bench green with the two-ring focus. **Invalid:** destructive border via `aria-invalid`. **Disabled:** 45% opacity.
- Paired with a secondary button (the waitlist); the status line beneath is a polite live region, Bench green on success and ink 2 otherwise.

### Navigation
- 64px sticky bar, frosted (72% white, 16px blur, 1.8 saturation) with an 8% ink hairline; red-dot wordmark at 24px tall on the left.
- Links are 32px, 10px padding, 6px radius, label type in ink 2; hover turns ink on a wash fill at 120ms.
- GitHub carries a live star count that appears only once fetched (`data-ready`); a number is never written into the page.
- The compact onboarding pill closes the bar on the right. Below `md` only GitHub and the pill remain.

### Links
- Inline links are Bench green, underlined at 1px with a 0.2em offset; the underline sits at 40% opacity and goes solid on hover (120ms). Muted links (licence, "Star on GitHub") underline in rule strong and turn `currentColor` on hover.

### Toasts
- Sonner, light theme, ink ground, paper text, ink border, 10px radius, Funnel Sans, 16px Lucide check or warning glyph. They confirm the copy and give the keyboard fallback when the clipboard fails.

### Crayon Marks
The world's playful device.
- **Source:** every raster lives in `public/assets/crayon/` and carries its generation prompt, either in a PNG tEXt chunk (`impeccable embed-prompt <file> --read`) or in a `.json` sidecar for the WebP scribbles. The kit keeps the prompts in `branding/signature/crayon/*.prompt.txt`.
  - From the kit: `underline-yellow.png`, `arrow-green.png`, `circle-red.png`.
  - From Codex: `scribble-warm.webp`, `scribble-cool.webp`, `tape.png`, `note-agents.png`, `note-boring.png`, `note-paste.png`.
- **Kinds:**
  - **Scribbles** (`.scribble`) sit behind a glass pane and bleed past its edges. `main` clips them at the viewport (`overflow-x: clip`).
  - **Tape** (`.tape`, 76–92px, rotated) straddles a frame's corner or top edge.
  - **Notes** (`.note`, 130–200px, rotated a few degrees) sit outside a frame, with a pen arrow into it.
  - The underline, arrow and circle lie directly on the UI they mark.
- **Placement:** absolutely positioned outside any `overflow: hidden` frame, `pointer-events: none`, empty `alt`. A mark adds emphasis and no content.
- **Loading:** hero marks load eagerly; every other mark is `loading="lazy"`.

### Pen Marks
- Inline SVG with `.pen`: `--pen` stroke, 2.25px, round caps and joins, no fill. Each path has `pathLength="1"` so it can draw in. Rings stretch with `preserveAspectRatio="none"` and `vector-effect="non-scaling-stroke"`.
- The wavy underline (`.pen-under`) is `text-decoration: underline wavy var(--pen) 1.5px`.
- Pens draw geometry: arrows, rings and underlines, never pictures.

### Motion
- **Hero entrance**: the glow blooms (1.6s) and the tray rises with a 6px blur clearing (1s from 100ms). The crayon underline sweeps once under "your own domain" from 500ms (900ms); with reduced motion it is static.
- **Headline reel** (December 2, 2026; Anime.js, `Hero.astro`): every 2.24s (a 2s dwell plus a 240ms turn), the first line rolls up one line behind a mask while the next rises one line into its place, both at once over 240ms: Claude’s, ChatGPT’s, Gemini’s, Grok’s, Claude’s again, looping. At rest one variant shows, unmasked. A 24px pause/play button beside the tiles, outside the H1, appears only while the reel runs; a hidden tab skips turns. No script or reduced motion (including a mid-visit switch) shows the static heading and no button.
- **Hero story** (`src/scripts/hero.ts`): plays once when 40% of the stage is in view, about 16s end to end.
  - Step 1: Sam's prompt types, its tool lines tick, the board's rows drop in staggered, the revision chip pops and Jonas and Lena slide into the people.
  - Step 2: Sam's card steps back (dim, scaled, blurred), the single sign-on row is marked with a Bench underline and Lena's thread draws in from it.
  - Step 3: Jonas's prompt types and his four MCP calls tick; the rows FLIP into their new groups (single sign-on to Done with its note, the invite fades in under To do), then the reply opens under Lena's comment and resolves.
  - Step 4: the cards clear, the board steps back with the Share popover (switch, password typing), Larkspur's view lifts out of the board by FLIP to its own place, and the pen rings the closed row. On a phone the popover is skipped.
  - The stage's flags (`data-s1`…`data-s4` and the beat flags) draw each frame in CSS; transitions run only under `data-anim`. The step rail jumps to any step and replays from there; the control pauses, resumes and replays. Leaving the viewport or the tab pauses it. Reduced motion, a mid-visit switch, or a script that never runs shows the settled step 4, and the rail then shows each step's frame without motion.
- **Marks are gestures** (`src/scripts/marks.ts`): each pen stroke, crayon wipe and tape plays once, at a hand's speed (380–640ms), when the reader reaches it. The script sets `data-seen`; an element with `data-follows` plays with the element it names. Pre-states exist only under `html[data-motion]`.
- **Product scenes** play once the same way, and the markup is always their last frame: the gather (scraps settle, the arrow sweeps, the host's library lands, the tape holds it). Captures never animate inside: a capture is a still of the product.
- **Scroll-linked** (CSS view timelines, behind `@supports`) is kept for position only: the feature list's items settling 14px and the three template captures fanning in. These move content but never fade it.
- **Pen on a capture:** the handoff's ring draws around the shell's notice when reached, like every pen mark. In Templates the pen underlines the rule in `SKILL.md`.
- **Feedback:** after a copy, the pill's harness marks give way to a Bench green check that draws in and holds for 1.8s. The pill's harness marks hop in turn after load and on hover. The pill scales to 0.97 on press. Captures do not move on hover. State tints stay at 120–160ms.
- **Reduced motion:** every frame is settled from first paint. There is no loop, no pause button, no parallax and no hop.

### Named Rules
**The Marks Point Rule.** Every mark points at a piece of product UI or a claim the page makes. A mark that points at nothing is decoration and gets cut.

**The Two Hands Rule.** Crayon is the child: colour, tape and handwriting, always generated rasters, never imitated in CSS. The pen is the annotator: crisp SVG geometry. They never trade roles.

**The Settled Frame Rule.** Everything must read correctly with no motion at all. Motion only adds the order in which the page assembles itself.

## Do's and Don'ts

### Do:
- **Do** keep the ground paper (#ffffff) and separate sections with a 1px rule (#e4e5e8) and the 80/112px band rhythm.
- **Do** use Bench green (#17613f) only for links, focus, the caret, `Live` and checked state.
- **Do** keep the primary button ink (#15171a) with paper text; hover to #2b2e33.
- **Do** show a product moment below the hero as a crop of a real capture (`src/shots.ts`), one claim per capture, with made-up data and alt text that says what the screen shows, and no disclaimer caption.
- **Do** set addresses, revisions, file names, commands and prompts in Fragment Mono.
- **Do** use the two-ring focus (2px paper, then 2px Bench green) on every interactive control.
- **Do** give each section several marks, each pointing at real UI; the feature list (1b) is the one fold without any. Crayon marks are generated rasters with their prompts embedded; pen marks are SVG geometry.
- **Do** frost a pane only over crayon colour, and check ink 2 against the most saturated part of the scribble behind it.
- **Do** keep the settled frame complete: motion is choreography on top, and reduced motion gets the settled frame from first paint.

### Don't:
- **Don't** give a section a coloured background band; colour lives in the scribbles behind glass.
- **Don't** use crayon colours (wax red, crayon yellow, crayon green, crayon blue) for interface text, borders, fills or icons.
- **Don't** imitate crayon in CSS, SVG or fonts, or draw pictures with the pen; and don't place a mark that points at nothing.
- **Don't** bring back the cream ground, the paper-craft look or a governing metaphor that themes the whole page.
- **Don't** cast hard or offset shadows; depth is the soft ink-tinted lift, and only on software frames and floating controls.
- **Don't** add a second sans or set marketing prose in mono.
- **Don't** hand-write markup that imitates the product below the hero, or repaint a capture to change what it says; crop it, or ask for a new capture.
- **Don't** write live numbers (stars, revisions) into the markup; show them only when fetched or stamped.
