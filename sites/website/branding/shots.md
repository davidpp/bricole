# Product captures

`bun run shots` (from `sites/website`) writes these images to [scripts/captures](../scripts/captures), with [shots.json](../scripts/captures/shots.json) recording each one's page, viewport, scheme and date. Every image is a page a local Bricole host served, at 1440×900 CSS pixels drawn at 2x, in the light scheme, uncropped. They stay out of `public/`, so no build serves them. The page serves only its crops: [src/shots.ts](../src/shots.ts) names each crop's capture and region, and `bun run shots crop` (also the last step of `bun run shots`) writes them as WebP into `public/assets/shots/`.

The data is fictional and follows the page's copy: Maya Chen (Finance, the host's admin), Lena Okafor (Sales), Jonas Weber (Product) and Priya Raman (Support), with four agents, each a service actor with its own token: Maya's ChatGPT, Maya's Claude Code, Jonas's Cursor and Rollout agent (CI). People act from their browser sessions; agents publish and call tools with their tokens. The board, App starter and mockup come from `templates/*`. The script builds them, runs `bricole publish` and fills them through their own tools and routes.

The pricing brief shows the original Markdown renderer. Only a full capture run needs the archived scaffold and its dependencies from npm. To check that source independently, run `bun create bricole@0.1.4 brief --template brief` in a temporary folder, then `cd brief`, `bun install --ignore-scripts` and `bun run build`. Website builds and `bun run shots crop` use the saved images. New briefs start in Docs.

## The images

Each line says what the image shows and which claim in the feature list (or the hero) it supports.

| Image | What it shows | Claim |
| --- | --- | --- |
| `home.png` | Maya's home, Cards view: the mockup and the brief under Yours, Partner CRM and Payments rollout · EU under Shared with you, each card with its cover, revision and owners. | Hero: one host for everything the team's agents make. |
| `home-list.png` | The same library as a list: owner, your access, revision, date. | Sign-in and roles. |
| `brief-thread.png` | Q4 pricing brief at r3 with the comment panel open: Lena's comment on the highlighted passage "drops the annual discount to 10%" and Jonas's on "Annual plans are 46% of Team revenue". | Comments. |
| `brief-revised.png` | The same tab after Maya's Claude Code published r4, replied and resolved Lena's thread: "Revised since you opened it: revision 4 is current", "r4 is current, reload" in the bar, and the thread moved under Resolved 1. | Comments: agents read the comments and publish the fix. Revisions: same URL. |
| `brief-resolved.png` | The brief reloaded at r4: the passage now reads "keeps the annual discount at 15%", Jonas's thread still open and marked "Revision 3, since revised", Resolved 1 collapsed. | Revisions; Comments. |
| `brief-access.png` | The Share card on the brief: six people and agents with Owner, Editor, Contributor and Viewer roles, the artifact link and Public website settings. | Sign-in and roles; Public websites (the entry point only). |
| `brief-revisions.png` | Revision history: revisions 1 to 4, r4 current. | Revisions. |
| `brief-activity.png` | Activity: Maya's ChatGPT publishing r2 and r3 and sharing, Lena and Jonas commenting "in a browser", Maya's Claude Code publishing r4, replying and resolving, each agent with its own `tok_` ID. | Audit log; which agent published what. |
| `board-thread.png` | Payments rollout · EU (the Team board template), eight EU markets by status and owner, with Lena's comment on the highlighted Italy row. | Comments on an app's rows; Your stack (server app with its own database). |
| `crm-thread.png` | Partner CRM (the App starter) with six partner rows, two ticked by Jonas, and Lena's comment on the highlighted Northwind row. | SQLite database; Comments. |
| `crm-connect.png` | Connect an agent on Partner CRM: the artifact's own MCP server URL, the `claude mcp add` command and its two tools, `read_todos` and `save_todos`. | MCP server. |
| `mockup-thread.png` | Refund screen mockup at r3 with Priya's element comment on Refund · Reason, and the Annotate button that element comments come from. An element thread has no mark in the page at rest; Show in page points at it. | Comments on any control (Mockup template). |
| `mockup-activity.png` | The mockup's Activity: Maya's ChatGPT sharing it, publishing r2 (a renamed button), then "rolled back to revision 1, saved as revision 3", and Priya commenting in a browser. | Revisions: rollback. |
| `host-people.png` | The host's People page as its admin sees it: four people and four agents with their host roles, and Add an agent. | Sign-in and roles. |

## What the captures do not show, and why

- **"Published with ChatGPT" on the home or the brief.** The product shows no agent or client name on a card or in the bar. Who published comes through only as the actor's name in Activity, so the agents here are service actors named after the agent ("Maya's ChatGPT"). Agents that connect over OAuth as a person would show as that person with a `con_` ID.
- **A rollback control.** Revision history lists revisions and opens read-only previews; it offers no rollback button. A rollback is `bricole rollback` or the publish operation; `mockup-activity.png` shows the one this script makes.
- **Publish of revision 1.** Activity starts at revision 2; the create that published revision 1 has no row.
- **The resolved thread expanded.** It stays under the collapsed Resolved 1 group; opening it is a click, which this script does not make.
- **Partner CRM's `find_account` tool** (section 5). The App starter ships a todo list with `read_todos` and `save_todos`; the CRM is its todo list holding partner rows.
- **Revision counts from the hero** (Payments rollout r8, Partner CRM r12). The board and the CRM are at r3: a first publish, the cover drawn from the seeded page, and its republish.
- **Live updates, file storage, public websites, artifacts reading each other, the sandbox.** A still shows none of them better than the surfaces above; Public website settings appears in `brief-access.png` without being opened.
- **The brief's table.** The brief renders CommonMark without tables, so the options are a list.

## What the page uses

| Fold · block | Crop | Capture |
| --- | --- | --- |
| Operators · Your data | `library` | `home-list.png` |
| Operators · Safe to run | `access` | `brief-access.png`, from "Who has access" down, under the artifact link |
| Mechanism · handoff | `revised` | `brief-revised.png`, the comment panel and the bar's right half |
| Templates · Docs | Astro crops the left 1000×750 pixels of the template preview | [Docs preview](../../../templates/docs/public/preview.png) |
| Templates · App starter, Mockup | `template-starter`, `template-mockup` | `crm-thread.png`, `mockup-thread.png` |
| Examples · Payments rollout, Decision brief, Partner CRM | `example-board` (`-narrow` on phones), `example-brief` (`-narrow`), `example-crm` | `board-thread.png`, `brief-thread.png`, `crm-connect.png` from under the command |

Unused for now: `home.png`, `brief-resolved.png`, `brief-revisions.png`, `brief-activity.png`, `mockup-activity.png` and `host-people.png`. The activity shots carry `tok_` IDs inside the rows a crop would want.

## Before using an image

- In-shell captures are one viewport: the shell is fixed to the window and the app scrolls inside its frame, so the brief and the board continue below the fold.
- `brief-access.png` and `crm-connect.png` show the local host's address, `https://localhost:<port>/a/art_…`, and `brief-activity.png` and `mockup-activity.png` show `tok_` IDs. Both are non-secret and belong to a host that no longer exists, but crop or cover them on the page.
- Artifact IDs, the port, the times and the `tok_` IDs change on every run; names and content do not.

## How the script gets there

- It starts its own host (`wrangler dev --local-protocol https`) on a free port with a throwaway `--persist-to` folder and settings passed in its environment, never reading `apps/host/.dev.vars` or the developer's local state, and stops it at the end.
- Chrome treats `localhost` and `art-….localhost` as different sites, so locally the artifact cookie set inside the shell's frame is dropped and the frame stops at "This view could not sign in" (the risk README "Develop" names). The script spends the entry ticket itself, as README's curl walk-through does, and gives Chrome the cookie the host minted as `SameSite=None`. On a deployed host, where the shell and the artifacts share a site, the frame keeps it on its own.
- "Revised since you opened it" appears when a tab comes back into view. The script opens and closes a second tab in Maya's window, so her tab fires its own `visibilitychange`.
- The board's and the CRM's covers are the seeded page as the shell frames it, 1200×750, republished as their SKILL.md files ask. The brief's and the mockup's come from their own `bun run cover`.
