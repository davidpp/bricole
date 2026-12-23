---
name: Bricole host
description: The host app and the shell around every artifact. A clean, white SaaS in the Bricole brand of sites/website, where the brand lives in the wordmark, the type, mono revisions and one green for links and focus.
colors:
  brand: "#17613f"
  brand-2: "#f5bc0b"
  paper: "#ffffff"
  wash: "#f6f7f8"
  rule: "#e4e5e8"
  rule-strong: "#cfd1d6"
  ink: "#15171a"
  ink-muted: "#50555c"
  ink-faint: "#6b7078"
  ink-hover: "#2b2e33"
  danger: "#a8322b"
  on-brand: "#ffffff"
  dark-paper: "#131416"
  dark-wash: "#1b1d20"
  dark-rule: "#2a2d31"
  dark-rule-strong: "#3b3f45"
  dark-ink: "#eceef1"
  dark-ink-muted: "#a3a9b2"
  dark-ink-faint: "#8b919a"
  dark-ink-hover: "#d4d7dc"
  dark-danger: "#f0958b"
  dark-brand-ink: "#5bbf8c"
typography:
  title:
    fontFamily: "Funnel Display, ui-sans-serif, system-ui, sans-serif"
    fontSize: "1.75rem"
    fontWeight: 650
    lineHeight: 1.1
    letterSpacing: "-0.025em"
  section:
    fontFamily: "Funnel Sans, ui-sans-serif, system-ui, sans-serif"
    fontSize: "0.9375rem"
    fontWeight: 600
    lineHeight: 1.3
  body:
    fontFamily: "Funnel Sans, ui-sans-serif, system-ui, sans-serif"
    fontSize: "0.9375rem"
    fontWeight: 400
    lineHeight: 1.55
  row:
    fontFamily: "Funnel Sans, ui-sans-serif, system-ui, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 400
    lineHeight: 1.45
  label:
    fontFamily: "Funnel Sans, ui-sans-serif, system-ui, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 500
    lineHeight: 1
  caption:
    fontFamily: "Funnel Sans, ui-sans-serif, system-ui, sans-serif"
    fontSize: "0.75rem"
    fontWeight: 500
    lineHeight: 1.2
  mono:
    fontFamily: "Fragment Mono, ui-monospace, SF Mono, Menlo, monospace"
    fontSize: "0.8125rem"
    fontWeight: 400
    lineHeight: 1.4
rounded:
  radius-xs: "4px"
  radius-sm: "6px"
  radius: "8px"
  radius-inset: "10px"
  radius-card: "12px"
  radius-sheet: "14px"
  pill: "999px"
spacing:
  space-1: "0.25rem"
  space-2: "0.5rem"
  space-3: "0.75rem"
  space-4: "1rem"
  space-5: "1.5rem"
  space-6: "2rem"
  space-7: "3rem"
  gutter: "1rem"
  container: "75rem"
  measure: "42rem"
  bar-height: "3.5rem"
  edge: "0.75rem"
components:
  button-primary:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.paper}"
    typography: "{typography.label}"
    rounded: "{rounded.radius}"
    height: "40px"
    padding: "0 16px"
  button-secondary:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    rounded: "{rounded.radius}"
    height: "40px"
    padding: "0 16px"
  input:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    rounded: "{rounded.radius}"
    height: "40px"
  list-card:
    backgroundColor: "{colors.paper}"
    rounded: "{rounded.radius-card}"
  list-head:
    backgroundColor: "{colors.wash}"
    textColor: "{colors.ink-muted}"
    typography: "{typography.caption}"
    height: "40px"
  list-row:
    typography: "{typography.row}"
    height: "56px"
  artifact-card:
    backgroundColor: "{colors.paper}"
    rounded: "{rounded.radius-sheet}"
  chip:
    textColor: "{colors.ink-muted}"
    typography: "{typography.caption}"
    rounded: "{rounded.pill}"
  avatar:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.paper}"
    rounded: "{rounded.pill}"
    size: "24px"
  top-bar:
    height: "56px"
---

# Design System: Bricole host

## Overview

**Creative North Star: "The product the landing page shows"**

The host is the white, precise SaaS that `sites/website` depicts in its hero: a list of artifacts on a team's own host, with whose each is, what you may do with it and its revision in mono. The landing page is the brand's Persuade surface; this is its Operate surface. Same paper, ink, Bench green, wordmark and type family, at product density, with the crayon reduced to one touch in empty states.

The host frames other people's work, so it stays quiet. Type does the hierarchy, hairlines separate, and colour does jobs: green for links, focus and the checked state; ink for the primary action; wax red only in the wordmark's dot. Light and dark follow the system: dark is the same roles on graphite paper.

This file replaces `apps/host/DESIGN.md` ("Manifestation glass", retired November 28, 2026). That world, the brand-tinted canvas, floating glass bar, sheet-on-canvas pages and the cardboard cover illustrations, is anti-reference now.

**Key characteristics:**

- White paper, near-black ink, Bench green as the one interface accent, ink primary buttons.
- Funnel Display for page titles only; Funnel Sans for everything else; Fragment Mono for ids, revisions and addresses.
- A full-width sticky top bar, frosted paper with a hairline, holding the wordmark, the navigation and the person.
- Listings as bordered list cards with a caption header row and 56px rows; cards as small artifact frames.
- One crayon mark, in empty states only.

## Colors

The website's near-monochrome cool greys with one green, defined as `--bricole-*` custom properties in `apps/host/src/edge/shell/ui/tokens.css`. The front matter's colors, rounded and spacing are generated from that file (`bun run design`; `bun run check` fails when they drift). Every colour a page uses is a token; an owner restyles the host by overriding `--bricole-brand` (and any other token) on `:root`.

- **Paper** `--bricole-paper` (#ffffff, dark #131416): the page, list cards, inputs, secondary buttons.
- **Wash** `--bricole-wash` (#f6f7f8, dark #1b1d20): hover, the current nav item, list header rows, card address bars, the segmented control's track.
- **Rule** `--bricole-rule` (#e4e5e8, dark #2a2d31) for every hairline; **Rule strong** `--bricole-rule-strong` (#cfd1d6) for control edges, chips and dashed empty states.
- **Ink** `--bricole-ink` (#15171a, dark #eceef1): text, the primary button, avatar discs. **Ink muted** (#50555c, 7.5:1) for secondary text and headers; **ink faint** (#6b7078, 4.9:1) for placeholders, icons and dates in a card foot.
- **Brand** `--bricole-brand` (#17613f) and **brand ink** `--bricole-brand-ink` (the brand, lifted to #5bbf8c or by OKLCH in dark): links, focus rings, the caret, checked inputs, and the edge of the part being picked for a comment. Never a large fill, never the primary button.
- **Brand 2** `--bricole-brand-2` (#f5bc0b crayon yellow) and **mark** `--bricole-mark`: text selection, the commented passage in the comment panel, and inside the frame the SDK's passage highlights and the tint of the part being picked. Nothing else.
- **Danger** `--bricole-danger` (#a8322b): invalid input and destructive confirmation text.
- **Wax red** (#c8372d) lives only inside the wordmark and the favicon, drawn in `layout.ts`; it is not a token.

**The One Accent Rule.** Green marks interaction: links, focus, checked. If something green is not interactive or a focus state, it is wrong.

**The Ink Button Rule.** `.action` is ink with paper text. Green carries links and focus; the button carries contrast.

## Typography

Fonts are self-hosted from `packages/shell/public/assets/fonts/` (the website's Latin-subset WOFF2 files with their OFL licences), declared in `ui/tokens.css`, and the two Funnel faces are preloaded by `renderDocument`. Fallbacks are the system sans and mono, with `font-size-adjust: from-font`.

- **Title** (Funnel Display 650, 1.75rem, -0.025em): the page's one `h1`, through `renderPageHead`. Nowhere else: not card titles, not empty states, not the artifact bar.
- **Section** (Funnel Sans 600, 0.9375rem): an `h2` above a list card ("Yours", "Shared with you").
- **Body** (0.9375rem, 1.55) and **row** (0.875rem) text; **label** (500, 0.875rem) on buttons, nav links and segments; **caption** (500, 0.75rem) on list headers and chips.
- **Mono** (Fragment Mono, 0.8125rem, tabular): revisions (`r12`), artifact ids and addresses, commands. Mono is never a costume for prose.

Fixed rem sizes; no fluid type on Operate surfaces.

## Layout

- **Top bar** (`.host-bar`, 56px, sticky): frosted paper (82% white, 16px blur) with a bottom rule, aligned to the 1200px container. Wordmark, then `.bar-nav` (Artifacts, Search, marked with `aria-current="page"`), then the person at the end. Around an artifact (`layout: "frame"`) it is the artifact's bar instead: the `b` mark, a divider, the title, the page's `barItems`, search and the person.
- **Page frame**: `layout: "wide"` is the 75rem container for listings; `layout: "column"` the 42rem reading column for forms and notices. Both sit directly on paper, 3rem below the bar (2rem on phones), with a 1rem gutter on phones and 2.5rem from 48rem.
- **Section frame** (`sectionFrame()`, `ui/section-frame.ts`): a section of several pages, such as Admin's Usage | People, draws every page, inside pages and confirmations included, in one width and one order: the section's switch on a line of its own, the way back beside it on a page inside, then the page head with only the page's own actions, then the content. Nothing in that first line depends on the page, so moving between the section's pages or drilling into one moves neither the edges, the switch nor the title. A confirmation holds its card to the 42rem measure from the frame's start edge, never centred. Admin's pages reach it only through `adminDocument()` (`admin-switch.ts`), which picks the wide container (HP11).
- **Page head** (`renderPageHead`): the title left, actions right on the same line, an optional lede below. 1.5rem to the content.
- **Phone** (below 40rem): the bar keeps the wordmark, the current nav item's label and icons for the rest, and the avatar without the name. List rows become two lines and their header row hides.

## Elevation & Depth

Flat by default. Separation is a hairline or wash.

- **Control edge** `--bricole-shadow-control`: inputs and secondary buttons at rest.
- **Frame lift** `--bricole-shadow-frame`: an artifact card on hover.
- **Pop** `--bricole-shadow-pop`: popovers and menus, including the artifact view's cards and the comment panel where it overlays the frame.
- **Focus** `--bricole-focus-ring`: two rings, paper then brand ink, on every button, input and card; links and plain controls get a 2px brand outline.
- **Glass** `--bricole-glass` / `--bricole-pane` with `--bricole-blur`: only on the sticky bar. The artifact view's cards and comment panel are solid paper, because people read and type in them over someone else's work (HA2). Solid paper under `prefers-reduced-transparency` or without `backdrop-filter`.

Declare elevation once: a list card has a border and no shadow; a hovered artifact card swaps to the lift.

## Shapes

4px tiny boxes, 6px nav links and segments, 8px buttons and inputs, 10px insets, 12px list cards and empty states, 14px artifact cards and frames, 999px chips, avatars and counters.

## Components

All shared components live in `apps/host/src/edge/shell/ui/`: one `.css` and one `.ts` of typed render functions per component (`button()`, `linkButton()`, `input()`, `select()`, `renderListingFilter()`, `renderPageHead()`, `sectionFrame()`, `radioList()`, `segmented()`, `listCard()` and its rows, `chip()`, `revision()`, `avatar()` and the people parts, `empty()`, `panel()` and its parts, `callout()`). Only `ui/*.ts` writes a component's class name; a page calls the functions and keeps only its own rules in the `.css` file beside its module.

Every page has one inline `<style>` in five cascade layers, declared first: `tokens, ui-sdk, base, components, pages` (`ui/styles.ts`). A later layer wins whatever the specificity, so a page rule beats a component rule; `ui-sdk` holds UI SDK's own element styles, under the host's. The shell's stylesheets sit in `pages`, and nothing is unlayered, so an owner's unlayered stylesheet wins over all of it. The gate holds the system: an oxlint rule refuses a component class outside `ui/`; stylelint refuses an unknown token, a raw colour outside `tokens.css`, a raw length on spacing, radius or type, and a page selector on a component class, against an allowlist that may only shrink (`config/css-allowlist.json`); and a test in `bun run test` fails on any class on a rendered page that no rule styles.

- **Buttons**: `.action` (ink primary), `.secondary` (paper, rule-strong edge, control shadow), `.quiet` (ghost); add `.is-small` for 32px; `.danger-action` is the destructive fill (`button({ tone, small })`). 40px by default with a mouse (`.is-small` 32px); on a touch screen (`pointer: coarse`) every button is 44px, `.is-small` included; 8px radius, label type, 120ms colour transitions, two-ring focus, 45% opacity when disabled. The comment panel and the frame's refusal use the same `.action` and `.secondary`, at the same 40px; the panel's thread controls are `.quiet.is-small`, muted until hovered. The panel builds its DOM in the browser and cannot import `ui/`, so `packages/shell/src/chrome/panel/look.ts` names the classes it writes.
- **Inputs**: `.input` (and the listing filter's field): 40px, paper, rule-strong edge, ink-faint placeholder, green border and two-ring focus, wash while disabled, danger edge with `aria-invalid`.
- **UI SDK field** (`textField()`): `@ui-sdk/web`'s `ui-field` around a native `.input`, with its label and hint as `ui-field-label` and `ui-field-description`, styled by `data-slot`. People only, which loads UI SDK.
- **Radio cards** (`radioCards()`): `ui-radio-group` whose `ui-radio` is the whole card: label and hint, a drawn ring whose green dot is the indicator, an ink edge when checked, the two-ring focus. One tab stop, arrow keys between cards. People only.
- **Radio list** (`radioList()`): native radios as rows, each a label around the radio, its name and a muted hint, tinted on hover, the radio in brand ink with the two-ring focus. For a form that must submit without a script, such as General access on the artifact view's Share card; the caller's fieldset and legend name the group.
- **UI SDK button** (`uiButton()`): `button()` inside `ui-button`, so the agent bridge lists and may press it; a destructive one sits in a `data-agent-confirm` form, and Save role carries the confirm mark on the button itself. `uiButtonAwaitingUpgrade()` renders it disabled with `data-awaits-upgrade` until People's entry has defined the elements; a `callout()` beside it, marked the same way, says why and goes when the button turns on.
- **Listing filter** (`renderListingFilter(label)`): a search field with its glyph (label visually hidden, repeated as the placeholder) and a polite status count. Disabled until the listing script loads; that disabled field is the loading state.
- **Segmented control** (`.segmented`): links or buttons on a wash track; the current one (`aria-current` or `aria-pressed="true"`) is a raised paper segment. The library's Last updated | Created sort and its Cards/List switch, History's Revisions | Activity, and the Admin switch in its section frame.
- **Section frame** (`.section-frame` > `.section-bar` + `.page-head` + `.section-body`, `sectionFrame()`): a button-high line with the section's switch, then on a page inside a quiet "Back to {section}" button with the back glyph (below 24rem just the glyph and the section's name, its `aria-label` still "Back to {section}", so the line never wraps on a 320px phone), on one line 1.5rem above the page head; the title's line is a button high, with or without actions; the body, with `narrow`, keeps the 42rem measure (`.is-narrow`). See Layout.
- **List card** (`.list-card` > `.list-head` + rows `.list-row`): a bordered 12px container; set the columns with `--list-columns` on the card. The header row is a caption on wash; rows are 56px with a rule between. A row whose primary link has `.row-link` is clickable end to end and takes the focus ring; a trailing `.icon` chevron nudges on hover.
- **Chip** (`.chip`): a round rule-strong outline in caption type, for a role or a kind.
- **Property chip** (`.prop-chip`, `properties.ts`): a wash pill with a hairline, in caption type, that links to the library filtered by its value. It shows the value only, and the key's name is in its accessible name. A row or card shows three, then a `+n` button whose popover lists every key and value, wrapped. Unknown keys and IDs are set in mono.
- **Property filter** (`renderFilterBar`): a secondary Filter button beside the listing filter, with an ink count of active filters. Its popover is a GET form, one fieldset of `property` checkboxes per enabled key ending in "Not set", with Apply in a wash footer. Below the toolbar, active filters are removable outlined tokens, then Clear filters and what this page shows ("12 artifacts match"). The page's `<title>` repeats both.
- **Properties card** (artifact view): opens from the bar's More menu and hangs from More. It has a section per key: values as removable wash pills, then a select (closed key) or text with a `datalist` (open key) and an Add, Set or Change button. A pending value dims and reads "Saving". A refusal shows in danger text under its control, and the typed text stays.
- **Revision** (`.revision`): mono, muted, tabular, `r` plus the number, with "Revision" for screen readers.
- **Avatar** (`.avatar`, 24px ink disc with the paper initial) and **person cell** (`.person-cell`: avatar then an ellipsised name).
- **Empty state** (`.empty`): a dashed 12px box, centred title and one line on what will appear and how. The only place a crayon mark may sit: `/assets/crayon/underline-yellow.png` behind the title (`.crayon-underline`), decorative, empty `alt`, its generation prompt embedded in the PNG.
- **Artifact card** (home only): a 14px frame, five to a 1200px row (13.5rem minimum track). The artifact's 16:10 preview is the top of the card, when it has one; then the title in Funnel Sans 600 at the row size, two lines at most; then one meta line in ink-muted at the small size, pinned to the card's foot: the date and the mono revision in "Yours", the role in plain text and the date in "Shared with you" under the owner's avatar and name. Tags end that line as one chip and a `+n` on a single line, the chip giving way first; only when not even a few letters fit beside the facts (a long role at the narrowest card) do they move together to a line of their own. No address bar: the ID stays on the artifact's own page. The owner's `…` floats on a glass disc over the preview's top-right corner, shown on hover and focus and always without hover. Lifts 2px with the frame shadow on hover.
- **People list**, **actor kind**, **notice**: kept from the previous system and restyled to tokens; the notice's redesign is still open.
- **Face** (`.face`, artifact view): a 24px initial, an ink disc for a person and a wash rounded square for an agent. The bar's Share button stacks up to three and the Share card lists one per person. Who else is here now stacks the same faces outside Share's outline, up to three (one on a phone, where Share drops its own faces), then "here", as a bar button named "n here now: names" that opens their faces and names in a bar menu; a status line says when that changes. Each comment leads with its author's avatar instead (`.avatar`, squared for an agent), as People draws them.
- **Bar menu** (`renderBarMenu`, `layout.ts`): a popover list of links and buttons on solid paper with the pop shadow, a 15px muted icon before each label, dropped from its button's end (a sheet below 30rem, the width the widest card needs). It is Tabbed through, not an ARIA menu. The account menu and the artifact view's More use it.
- **Signed-in person** (`.actor`): the ink initial disc alone, on every page. Its accessible name and tooltip carry the full label; it opens the account menu, headed by the label, with Settings, then Admin (`icons.admin`, a shield) for a host admin when the page passes `renderDocument`'s `admin` flag. Sign out comes last for everyone, including on Settings. It is a native submit button, not a link. Without the Popover API it is a plain link to Settings, and the artifact bar shows a Search link in place of More.
- **Artifact view** (`artifact.ts`, `packages/shell`): the bar (mark, title, mono `r4` that opens the history, then who else is here now as free-standing faces and the word "here", opening their names, then Share with faces, Comments as an icon with its count, More, the person's face); the frame edge to edge below the bar's hairline; the comment panel as a full-height 24rem card over the frame's right edge (the right-hand segment of a folded screen in book posture), and a bottom sheet below 30rem, its buttons, fields, avatars and empty state drawn from `ui/`; Share, Connect and history as cards hanging from their buttons, sheets below 30rem like the menus. When the bar runs out of room its items leave in order: the labels and Share's faces below 40rem, then the revision (still in More as App releases) below 30rem, then, at 22.5rem and below, who else is here, which moves into More as a Here now row shown only while someone is. Every bar control is 44px on a touch screen. A loading hairline and a refusal state cover the frame while the host's hand-over page is in it.
- **Comment button, picker and highlights** (`packages/sdk/src/annotator/`, inside the artifact frame): the frame is cross-origin, so the host's tokens never reach it. They read the host's names (`--bricole-primary`, `--bricole-primary-hover`, `--bricole-on-primary`, `--bricole-brand`, `--bricole-brand-ink`, `--bricole-brand-2`, `--bricole-mark`, `--bricole-paper`, `--bricole-rule`, `--bricole-ink-muted`, `--bricole-radius`, `--bricole-shadow-frame`, `--bricole-shadow-pop`, `--bricole-font-text`), which an app may set, and fall back to the host's own values, light and dark, copied from `ui/tokens.css`. The Comment button is the host's 40px primary button, ink with paper text, with the two-ring focus in brand ink; the hint beside an uncommentable selection is solid paper with the pop shadow. A commented passage takes crayon yellow at 45% over the app's own page (or `--bricole-mark` when the app sets it), the one picked in the panel 70% and underlined in the brand; a part being picked takes a brand edge and a yellow tint. Highlights and the picker follow the app's colour scheme; the button and hint follow the system's. Under forced colours each keeps an edge in system colours.

## Motion

State only, 120–240ms, `--bricole-ease` (`cubic-bezier(0.16, 1, 0.3, 1)`). Hover tints at 120ms; a card lifts 2px and a row's chevron nudges 2px at 160ms. No page-load choreography. Everything is settled under `prefers-reduced-motion`.

## Do's and Don'ts

### Do

- Start every page with `renderDocument` and `renderPageHead`, and compose `ui/` components before writing page CSS.
- Use tokens for every colour, radius, space and duration. Add a token to `ui/tokens.css` rather than a literal.
- Set ids, revisions and addresses in Fragment Mono.
- Write empty states that say what will appear and how it gets there.
- Check both schemes; dark is the same roles, not a separate look.

### Don't

- Don't bring back the brand-tinted canvas, the floating rounded glass bar, sheets on a canvas, or the cardboard covers.
- Don't use Funnel Display below the page title.
- Don't make the primary button green, or use green for decoration.
- Don't use crayon outside empty states, sign-in and notices (the host world's first rule), and never imitate it in CSS.
- Don't put a shadow and a border on the same resting surface.
- Don't set labels in tracked uppercase.

## Decisions

- **HD1. The world is pinned, not rolled.** The brief pinned the world to `sites/website/DESIGN.md` and the library to `HostList.astro`, so no concept roll ran (surface brief `apps/host/.impeccable/surfaces/src-edge-shell-home-ts.md`, `seed: none (pinned)`; the skill resolves briefs under `apps/host/.impeccable/`, not the root).
- **HD2. Dark stays.** The website is light-only, but PRODUCT.md records the owner commitment (November 24) that light and dark follow the system. Dark uses the same roles on graphite paper.
- **HD3. Flat pages, one sticky bar.** The floating 16px glass bar and the page sheet on a tinted canvas are gone; the bar is full-width frosted paper with a hairline, and pages sit directly on paper. Glass only where something floats over content.
- **HD4. Ink primary, green accent.** Follows the website's Ink Button Rule. `--bricole-brand-fill` and `--bricole-on-brand` remain for checked states and older consumers.
- **HD5. Token names kept, values replaced.** Existing `--bricole-*` names that other pages and the comment panel read (`canvas`, `sheet`, `sunken`, `hover`, `control`, `field`, `brand-fill`, `on-brand`, `shadow`, `sheet-shadow`, `radius-bar`) now alias the new roles, so pages not yet redesigned render in the new world without edits. The artifact view and the host pages should move to the role names (`paper`, `wash`, `primary`, `shadow-frame` …); the alias block can go once nothing reads it.
- **HD6. Cards stay, covers go.** Cards and List both remain (the `?view=` link, the Settings preference and the README promise both). The illustrated covers were the earlier paper-craft identity; a card is now a small artifact frame. An artifact's own preview image (the raster file a revision names as `preview`) is not a cover: it is the artifact's content, drawn in a 16:10 wash frame. The search page still shows covers until the host pages retire them, then `coverImage` and `packages/shell/public/assets/library/` can be deleted.
- **HD7. Columns from the data we have.** The listing carries title, owners, role, revision and since; it has no kind, last publisher or audience. Both sections share one grid (Artifact, Owner, Your access, Revision, date) so they align; in "Yours" the owner reads "You". Cards in "Yours" drop owner and role, which the heading already says. The grid takes more columns when `ListedArtifact` grows (a host API change).
- **HD8. Owner logo deferred.** The previous `--bricole-logo` mask is removed: the bar draws Bricole's own wordmark and mark as inline SVG so the dark scheme can turn the letters. How an owner supplies a logo is designed with brand intake.
- **HD9. The filter explains a miss.** When a filter hides every row, each section hides and the page offers Search across the whole library.
- **HD10. A creator's empty library shows the connect command.** `renderHomePage` takes this host's `mcpUrl` (index.ts passes `new URL("/mcp", request)`) and prints `claude mcp add --transport http bricole <url>` in mono. Card address bars show the id shortened in the middle (`art_dken…d6fu`) so the title leads.

### Host pages

Prefixed HP so they don't collide with the artifact view's decisions.

- **HP1. Settings-like pages are panels.** Settings, Public website, Delete, and the consent screen each put one task in a bordered 12px panel. The task's action sits in a wash footer at the panel's end: Save, Publish or Take offline, Delete or Cancel, Allow or Deny. A link to another settings page is a whole-panel row with a chevron. The panel, callout and danger button are components in `ui/`; the check list and status chip stay page parts in `apps/host/src/edge/shell/page-parts.ts`.
- **HP2. One red control per page.** `.danger-action` (a danger fill with paper text) appears only on Delete artifact and Disconnect all, inside a panel with a danger-mixed edge. Disconnect stays a quiet secondary per row, with no confirmation step.
- **HP3. Checks, not green bullets.** What an app may do is drawn as an ink-muted check list on consent and Connected agents. The green list markers broke the One Accent Rule.
- **HP4. Consent is a narrow card.** It is 32rem wide and opens with the two parties drawn as initials (the app and you). The loopback warning is an attention callout. Allow comes last in the footer, and stacks first on a phone. A line under the card points to Connected agents.
- **HP5. Connected agents are list cards.** Each app is a card: a wash head row with its initial, its name, where it runs and a count, then one row per connection. Filtering hides whole cards, as `admin/listing.ts` expects.
- **HP6. History reads like the library.** History is two pages behind one Revisions | Activity segmented switch in the page head's actions, beside Back to artifact. Revisions is a list card of rows, with Current as a chip and a mono range under it; its rows carry only numbers because no operation lists revisions with author and date (a host API change). A single revision is drawn like a library card, with a wash address bar (lock, address, mono revision, Read-only) over the preview frame. Activity is the event log oldest first, 50 facts a page: a list card per UTC day under a dated h2, each row an avatar, who did what, how they were signed in and a tool call's outcome as a chip, with Earlier and Later below.
- **HP7. Search is the library's List.** Search uses the same list card, columns and phone stacking as the library, so the cardboard covers are gone from the last page that showed them. The field is a `<search>` landmark with an ink Search button.
- **HP8. Notices are centred, with the crayon.** A notice is centred under a crayon underline, which the host world allows in notices and sign-in. It offers a primary way on and, when signed in, a secondary one. The consent and website errors use the same `renderNotice`.
- **HP9. No link above a title.** "Back to artifact" goes in `renderPageHead`'s actions slot, never as a link or eyebrow above the h1.
- **HP10. The Admin section is Usage and People.** An admin reaches it from the account menu's Admin row (`actorItem` in `layout.ts`) or Settings' Admin panel (`adminLink` in `settings.ts`), both linking to `/usage`; there is no bar item and no `/admin` page. Usage was removed for a while and came back with the Usage | People switch ([admin spec](apps/host/.impeccable/surfaces/admin.md)).
- **HP11. Admin pages share one section frame.** Usage was 75rem and People 42rem, and each page spliced the switch into its own head beside different buttons, so switching sections or drilling in moved the page's edges, its title and the switch. The ask: "Our admin should share a proper page structure, that go to our design system". Every Admin route, Usage, one artifact's usage, People, one person, the token receipt, the three confirmations and the unavailable states (People's, and a person's page or revoke-all confirmation whose read failed after the viewer was admitted, `renderPersonUnavailable`), renders through `adminDocument()`: the wide container, which the host bar aligns to and Usage's six-column table needs, and the section frame (Layout). The person's panels take the full width, as Settings-like rows on a wide page; only a confirmation narrows, to the measure, from the same start edge. The way back on an inside page sits in the section bar, after the switch, rather than in the head's actions: this amends HP9 for sections, because a back button among a head's actions moves with the title's length on a phone, and the bar is the one line that never moves. Pages outside a section keep HP9.

### Artifact view

Numbered HA so they cannot collide with the HD decisions for the host pages.

- **HA1. The comments float, full height, and never narrow the artifact.** The owner asked for "comments/in-artifact interaction floating", so the panel is a full-height card over the frame's right edge (Canva's comment panel is the reference), not a docked column. It stays the same manual popover, so the router's `#comments`, `showPopover()` on a proposal, Escape and the picker work as before. On a phone it rises as a bottom sheet over the artifact.
- **HA2. Cards are solid paper.** The earlier frosted cards over the frame read poorly over busy artifacts. Glass stays on the sticky bar only (amends HD3's "the comment panel over the frame").
- **HA3. The artifact is not a sheet.** The inset, rounded, shadowed artifact on a canvas is gone; the frame fills everything below the bar's hairline. The app keeps its own light scheme.
- **HA4. Share shows who can open it.** The bar's access pill became Share: up to three faces, `+n`, and the word; the card leads with the link to send, then who has access, then the owner's website and delete links. It opens the same card as before, and grants are still managed elsewhere. Pressed bar buttons are wash and ink, never the green fill (One Accent Rule). The revision is mono `r4` with a history glyph.
- **HA5. The frame says when it is opening, and when the host refused.** The shell ends loading on the frame's `load` of a document it cannot read (the artifact's origin), so an app without the SDK still settles it; a host page that is not the entry's form is restated as a refusal with Try again and All artifacts. The artifact origin's own "could not sign in" page is cross-origin and stays unstyled (a change to the host's artifact-origin edge).
- **HA6. Properties are links, not labels.** Property values render as wash chips that filter the library, kept apart from the outlined role chip, which links nowhere. The filter is a GET form, so it survives reload and a sent link. See `apps/host/.impeccable/surfaces/properties.md`.
- **HA7. Two primary actions, one More.** The bar was cramped: every feature took a button and a word, and the person's full email sat at the end. The bar's end is now Share, Comments as an icon with its count, More, and the person's initial. More holds Search, App releases, Activity, then Connect an agent and Properties when they apply; Connect and Properties hang from More. Choosing an item that opens a card closes the menu first (the shell's router), so the card is not nested in the menu and closing it leaves the menu shut; it opens as if from More, so Tab from More enters it and closing it returns focus to More. Without the shell's script the browser nests the card under the menu, which stays open beneath it.

## References

Read-only Mobbin references for craft level and structure (not the look):

- Replit projects table with search, filters and a grid/list toggle: https://mobbin.com/screens/3892ede1-aaca-42b4-8593-323273e16948
- Contra projects table in a bordered card with a toolbar: https://mobbin.com/screens/01c49a12-ca35-4d2e-8f53-e88fd421fd23
- Descript "Shared with me" with owner avatars and a view switch: https://mobbin.com/screens/6549c54d-76f9-4287-89af-7f21ebbdf1bd
- Base44 files table with a page title and lede: https://mobbin.com/screens/e1ffa073-f28e-4f17-b51d-f6c12c18285c
- Canva editor with a floating comments panel at the right edge (HA1): https://mobbin.com/screens/23db3961-f4c8-446f-90e4-73e759b4b828
- Productboard document comments, for thread density and the quoted passage (HA1): https://mobbin.com/screens/14c7222d-52cf-45c3-9fbe-8367c9eaf518
