# Product

<!-- impeccable:product-schema 1 -->

Bricole's product direction, written for front-end work and for anyone deciding what Bricole should do next. How the platform works today is in the [architecture page](wiki/architecture.md).

## Product Purpose

Bricole is an open-source host for the pages and small apps people build with agents. Each artifact gets a stable address on its own origin, a list of the people who may open it, revisions that can be rolled back, and, in every official template, comments anchored to the passage a reader selected. The work outlives the session that made it, and the next agent can read a reader's comment and publish the fix at the same address.

It works when a reader who is not the author leaves a comment on a specific passage, a fresh agent in a different harness finds and applies it with its own credentials, and the reader sees the correction at the same URL.

## Platform

web

## Stack

Hono renders the host pages on a Cloudflare Worker. Vite builds the browser entries in `packages/shell`: the library, Connected agents and the shell around each artifact, with TanStack Router for URL state and TanStack Query Core for comment reads and writes. Host pages draw every shared component from one design system in `apps/host/src/edge/shell/ui/`, styled with `--bricole-*` custom properties ([host design system](DESIGN.md)). Each artifact supplies the UI that runs inside its frame.

## Users

- **The reader.** Someone an artifact was shared with. They often arrive cold from a link in chat, email or a ticket, are often not the author, and may be on a phone. They open a rollout board, a design brief or a benchmark report to understand something or check a fact.
- **The commenter.** A reader allowed to comment. They point at a passage and say something in their own words: a correction, a question, a request for a different view. They cannot publish.
- **The author.** Usually an agent in Claude Code, Codex, Cursor, OpenCode or a shell, acting for a person. It publishes and revises over HTTP and MCP and rarely sees the browser UI. Its success shows on the reader's screen.
- **The operator.** A team or an individual that runs the host in its own Cloudflare account, on its own domain, and chooses how people sign in.

## Positioning

People and agents are equal callers of the same scoped HTTP and MCP operations; the browser is not privileged. Comments are anchored to the exact passage and revision the reader saw, in a collaboration layer separate from the content, so readers can steer work they don't own. The team keeps its own choice of agents, sign-in, domain and Cloudflare account.

## Operating Context

- Arrival is usually a private link pasted into chat, email or a ticket, opened after signing in with an emailed code, Cloudflare Access or the team's OpenID Connect provider. Artifacts can also be shared by link, optionally behind a password.
- A signed-in person can start at the library at `/`, which lists what they own and what was shared with them. Settings → Connected agents is where they review and disconnect clients. Admins also see usage and people.
- Reading ranges from a quick glance to a careful review before a decision. Artifacts are working documents or deliverables, short-lived or long-lived: a working document can serve its whole purpose in one sitting, and a deliverable is something a recipient takes away and uses. The same frame should feel right for a one-meeting sketch and for a board people return to.
- Comments happen in place: select a passage, write, submit. The host shows each artifact's history and activity, and a revision can be published as a public website.

## Capabilities and Constraints

- An artifact is a deployable bundle carrying its own UI, server code, data and tools. The core supplies only primitives: publish and rollback, identity and grants, comments, operations and the runtime. Apps are templates on top: an interactive mockup, a blank React app, a full-stack starter, a team board and a collaborative document.
- Revisions are immutable. A stale write is a conflict, and the UI says that someone else has revised the page since it was opened.
- Permission to comment is separate from permission to publish. The reader can tell what they may do on a page without hitting an error first.
- The library lists only what the signed-in person can already open, their own first.
- Tokens, passwords and session credentials never appear in URLs, documents or logs. A share link is the one deliberate exception: its secret rides in the URL fragment, which the browser never sends to the server, and is exchanged for a read-only visit.
- Layout works at phone width. Working without JavaScript is not a requirement.

## Brand Commitments

- The product name is **Bricole** and its domain is `bricole.app`.
- The host is the white, precise SaaS the landing page depicts: the wordmark, the type, mono revisions and one green for links and focus. The artifact is the brand; host chrome stays quiet so an owner's design language can replace Bricole's later ([host design system](DESIGN.md)).
- The landing page pairs a child's crayon and bricolage with exact depictions of the product ([landing design system](sites/website/DESIGN.md)).
- Voice: plain, precise and calm. Name the actual state ("Revised since you opened it", "You can comment but not edit") instead of reassuring or celebrating. No marketing copy inside the host.

## Evidence on Hand

- Fictional data only: the people and teams in `sites/website/scripts/seed.ts` and the template seeds. The landing page's captures are a local host serving that data.
- There are no users, customers, testimonials or metrics yet. Do not invent any.

## Product Principles

1. **Content first, host second.** Every piece of chrome justifies itself against the author's content.
2. **Point, then speak.** Feedback starts from what the reader is looking at, captured exactly (passage and revision) so a comment still makes sense after the page changes.
3. **Say who can do what.** Permissions are product state the reader can see.
4. **Neutral enough to re-skin.** Choices live in tokens, not hard-coded styles, so an owner's design language can replace Bricole's without touching structure.
5. **Primitives in the core, apps as templates.** A concept only one app needs belongs in that app's template.

## North stars

Promises the product is judged against. Each names a result that would count against it.

| Promise                                                                                                                                                                            | What would undermine it                                                                     |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| One static page is a complete deliverable: an author publishes one HTML file without a repo, a database schema or a per-page Worker.                                               | The author must scaffold an app or define a schema to share a page.                         |
| People and agents use the same scoped operations.                                                                                                                                  | A choice of client changes what a caller may read or do, or hides who acted.                |
| Code and content evolve independently: rolling an app back leaves its data, comments and current access as they are.                                                               | Restoring yesterday's UI rewinds records or brings back a revoked credential.               |
| Work survives the session and harness that made it: a second agent with its own credential opens the artifact, reads a reader's comment and publishes the fix at the same address. | Continuing needs copied chat history or the owner's credentials.                            |
| People can steer the work and control its audience: a reader comments on what they see, and revoking a reader closes their access.                                                 | A later publish loses a reader's correction, or a revoked reader keeps reading.             |
| Independent artifacts feel at home together: a page can list and link to the viewer's other artifacts without moving their data.                                                   | Navigation exposes a title to someone who cannot open the artifact.                         |
| Owners bring their own design language and agents.                                                                                                                                 | Changing the look needs a change to structure, or a team must switch agents to use Bricole. |

## Accessibility & Inclusion

Target WCAG 2.2 AA. Commenting on a selection has a keyboard path and never depends on a mouse-only gesture. Submission results are announced to assistive technology. Respect `prefers-reduced-motion` and `prefers-color-scheme`. Body text stays comfortable at 200% zoom and at phone width.
