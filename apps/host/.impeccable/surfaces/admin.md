---
version: 1
slug: "admin"
primary_target: "src/edge/shell/people.ts"
related_targets:
  [
    "apps/host/src/edge/shell/settings.ts",
    "apps/host/src/edge/shell/page-parts.ts",
    "apps/host/src/edge/shell/layout.ts",
    "apps/host/src/edge/shell/ui/tokens.css",
    "packages/protocol/src/operations/host.ts",
  ]
---

# Host admin: Usage and People (`/usage`, `/people`, and the pages inside them)

Mode: Operate. An admin opens the host's people to onboard an agent, change who may create artifacts, hand out or pull a `pat_` token, cut off a connected app, or offboard someone. Visits are rare and deliberate, so the page is plain, complete and safe rather than fast to scan. It follows the library's world (`src-edge-shell-home-ts.md`) and borrows the Settings, Connected agents and Delete pages' parts. It adds no new visual language.

The spec for the host admin page. The shared section frame is under "One frame for the section". This spec covers People in detail; Usage's content is in `usage.ts`. It was written from the existing product record without a separate interview; the product-level choices it assumes are listed under Open decisions. Mocks: `apps/host/.impeccable/mocks/admin/index.html` lists every state. Each mock is rendered through the real `renderDocument`, `themeCss` and `partsCss`. The mocks are historical: they predate the section frame and draw the old 42rem column with Back in the head, so `people.ts`, `people.css` and `ui/` are the reference, not the mocks' CSS. The yellow pill at the bottom of each mock names the state and is not part of the product.

## Job, audience, outcome

- **Who.** An actor whose host role is `admin` ([roles](../../../../wiki/http-operations.md#roles)). The role holds `actors.manage` and `credentials.manage` together, so the page treats them as one: an admin sees all of it, and anyone else sees none of it. The first visitor is often the operator who just ran `bun run admin role <act_…> admin` on themselves.
- **Done when.** The admin finds the person, sees their host role, status and credentials at a glance, and changes one thing with a form that works without JavaScript. The result shows on the page they return to.
- **Product truth.** Admin is a set of ordinary operations, each attributed to the admin who called it. The page is one more caller of the twelve host operations, through the same gate. It never invents a permission check of its own.

## Routes and placement

| Route                                    | Method                       | Operation(s)                                                                                                 | Answers                                                                                                                                                                                  |
| ---------------------------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/people`                                | GET                          | `listActors`                                                                                                 | the list (mock `people.html`)                                                                                                                                                            |
| `/people`                                | POST `csrf, label, hostRole` | `createActor`                                                                                                | 303 `/people/{act}?done=created`                                                                                                                                                         |
| `/people/{act}`                          | GET                          | `listActors` (find the one), `listTokens`, `listConnections`; directory `named()` for each `revokedBy`       | the person page (mock `person-person.html`)                                                                                                                                              |
| `/people/{act}/role`                     | POST `csrf, role, confirm?`  | `setHostRole`                                                                                                | 303 `/people/{act}?done=role`. Dropping your own admin role without `confirm=1` answers 303 `/people/{act}/role?to={role}` instead. On success with your own role changed, 303 `/`       |
| `/people/{act}/role?to=`                 | GET                          | `listActors` (the gate, and your own row)                                                                    | self-demotion confirmation (mock `confirm-self-demote.html`). Only for your own ID while you are an admin, and a `to` of member or creator; anything else is the not-found page          |
| `/people/{act}/tokens`                   | POST `csrf`                  | `issueToken`, then `listTokens`                                                                              | **200**, the token receipt: the person's head and facts and the token panel, with no form (mock `person-token-issued.html`). The one form that does not redirect: see "Token shown once" |
| `/people/{act}/tokens/{tok}/revoke`      | POST `csrf`                  | `revokeToken`                                                                                                | 303 `/people/{act}?done=token-revoked`                                                                                                                                                   |
| `/people/{act}/connections/{con}/revoke` | POST `csrf`                  | `revokeConnection`                                                                                           | 303 `/people/{act}?done=connection-revoked`                                                                                                                                              |
| `/people/{act}/connections/revoke`       | GET / POST `csrf`            | GET: `listActors` (gate, label) and `listConnections` (app names, count). POST: `revokeConnections`          | GET: confirmation (mock `confirm-revoke-all.html`); with no live connection it redirects 303 to the person. POST: 303 `/people/{act}?done=connections-revoked&count={n}`                 |
| `/people/{act}/disable`                  | GET / POST `csrf`            | GET: `listActors` (gate, label; an already disabled actor redirects 303 to the person). POST: `disableActor` | GET: confirmation (mock `confirm-disable.html`). POST: 303 `/people/{act}?done=disabled&connections={n}&tokens={m}`, or 303 `/` when you disabled yourself                               |
| `/people/{act}/enable`                   | POST `csrf`                  | `enableActor`                                                                                                | 303 `/people/{act}?done=enabled`                                                                                                                                                         |

- **Not `/admin`.** `/admin/*` is the operator token's JSON namespace (`edge/routes/admin.ts`), mounted before the shell. Keep it separate.
- **Order on every POST.** First the caller: no session gives 401 text, a session lookup that throws the 503 error page, and a signed-in actor who is not an admin gets the not-found page. Decide that with `listActors`, refused means not-found, before anything else. Only then check CSRF, then read the form, then the self-demotion redirect, then the write. CSRF stays before every mutation. A non-admin therefore always sees not-found, never a CSRF or validation answer that would reveal the route.
- **Plain forms.** The operations use PUT, DELETE and JSON bodies, which a form cannot send. Each POST route above reads a bounded form body, as `/connections/disconnect` and `/settings` do, checks `csrf` with `csrfRefusal`, and calls the named operation's handler as the session's actor. The host gate decides each call. Never call the directory's write directly.
- **How an admin gets here.** The Admin section is Usage | People. An admin reaches it from the account menu's Admin row (`actorItem` in `layout.ts`) or the Admin panel on Settings (`adminLink` in `settings.ts`), both of which open `/usage`. The host bar does not change. Usage was removed for a while and came back with the switch.

## One frame for the section

Every Admin route renders through `adminDocument()` in `admin-switch.ts`, never `renderDocument` directly: Usage, one artifact's usage (`/usage/artifacts/{art}`), People, one person, the token receipt, the three confirmations, and the unavailable and not-configured states. A read that fails after the viewer is admitted (the person page's names, the revoke-all confirmation's connections) answers 503 with `renderPersonUnavailable`: the person's head and an alert, in the frame; a directory that cannot list actors at all answers `renderPeopleUnavailable`. It fixes two things a page no longer chooses (DESIGN.md HP11):

- **One width.** The wide container (75rem), which the host bar aligns to and Usage's six-column table needs. People's list card and a person's panels take the full width; their hints and ledes keep the reading measure on their own. A confirmation's card alone narrows to the 42rem measure, from the frame's start edge, never centred.
- **One order.** `sectionFrame()` (`ui/section-frame.ts`): the Usage | People switch on a line of its own, `aria-current="page"` on the section's own page and `"true"` on a page inside it; on an inside page, a quiet "Back to Usage" (which keeps the range) or "Back to People" button after the switch (below 24rem it shows the glyph and "Usage" or "People" only, with the full words as its `aria-label`, so the bar stays one line at 320px); then `renderPageHead` with the page's own actions only (People's Add an agent); then the content. The title's line is a button high with or without actions. Switching sections or drilling in moves neither the page's edges, the switch nor the title. A confirmation shows no Back: its Cancel is the way back to the person.
- **Who sees nothing.** A signed-in actor whose role is not admin gets `renderNotFoundPage` with status 404, on every GET and POST above (mock `not-available.html`). The page does not check the role itself: when any operation the route calls answers `forbidden` or `insufficient_scope`, the route answers not-found. An `Authorization` header gets 403 text, "People require a signed-in browser.", as Settings does. Without a session, a GET redirects to `/auth/access?next=…`, and a POST answers 401 text, "Sign in to manage people." A session lookup that throws, rather than finding no session, answers `renderErrorPage` with status 503 on every route, naming no one, since who is asking is not yet known.
- **Headers on every response.** `Cache-Control: private, no-store`, `Content-Security-Policy: frame-ancestors 'none'`, `X-Frame-Options: DENY`. The token answer also sends `Referrer-Policy: no-referrer`.
- **Unknown `{act}`, `{tok}` or `{con}`.** A malformed ID, or an actor that `listActors` does not list, gets the not-found page. Repeating a revoke is not the same for both credentials. `revokeConnection` on a connection already revoked answers 200 with the original record, so the page treats it as success: 303 `?done=connection-revoked`. `revokeToken` on a token already revoked answers `not-found`, so the page answers 303 `?error=gone`, "That was already revoked. The lists below are current."

## The list: `/people`

Built with `adminDocument({ section: "people", title: "People", … })` (see "One frame for the section"). `nav` stays unset: People is not a bar item.

1. The page head: `{ title: "People", titleId: "people-title", lede: "Everyone on this host, their host role, and the tokens and connections that act as them.", actions: linkButton({ tone: "secondary", href: "#add-agent", label: "Add an agent" }) }` (`people.ts`, mock `people.html`).
2. A flash callout, when the query asks for one (see Copy).
3. While the viewer is the host's only enabled admin, a `.callout` with `partIcons.info`. This covers the operator who just named themselves admin with `bun run admin role`, whether or not others have signed in yet. Two texts:
   - When the viewer is the only actor (mock `people-first-run.html`): "**You’re this host’s first admin.** Teammates appear here the first time they sign in, as members. Open someone to change their host role. To let a program act on this host, add an agent below and issue it a token."
   - Otherwise (mock `people.html`): "You’re the only admin, so you can’t stop being one until you make someone else an admin."
4. With two or more actors, `renderListingFilter("Filter people")` in a `.people-toolbar`, plus the hidden `<p class="filter-empty" data-filter-empty hidden>No one matches. Try fewer letters.</p>`. It works like Connected agents' filter: present without script, disabled until the listing script runs. People's own entry (`packages/shell/src/admin/people.ts`) loads `admin/listing.ts` only when the page has a filter; it selects `.people-items > li` and matches on the row's text.
5. The list card, in the home's shape: `div.list-card.people-rows > div.list-head[aria-hidden] + ul.people-items > li.list-row`. Columns: Name, Host role, Status, Added, chevron (`--list-columns: minmax(0, 1fr) 6.5rem 6.5rem 6.5rem 1rem`). Each row:
   - `.person-cell` with an `.avatar` (agents add `.is-agent`, a rounded square, as the comments and Share draw agents), then `a.row-link` to `/people/{act}` with the label, then `<span class="actor-kind">Agent</span>` for an agent and `<span class="person-you">(you)</span>` for the viewer.
   - `.row-facts` (`display: contents` on wide screens) holding the role name (Member, Creator or Admin), the status (`<span class="status">Active</span>` or `<span class="status is-off">Disabled</span>`) and the date added (`day(createdAt)` in a `<time>`, with a `.phone-only` "Added " prefix).
   - `icons.chevron`.
   - A disabled row adds `.is-disabled`: muted name and a faint avatar. The status text says it, not the color.
   - Order: as `listActors` answers, oldest first. Below 40rem the facts drop to a second line under the name (see the mock at 390px).
6. **Add an agent** (`form.panel.add-agent#add-agent`, POST `/people`):
   - The head reads "Add an agent", with the hint "An agent is a program that acts on this host with a token: a release script, an importer, a CI job. People don’t need adding: they appear here the first time they sign in."
   - The Name field: `textField()`, a UI SDK `ui-field` around `input.input[name=label][required][maxlength=200]`, placeholder "Release bot", hint "Shown wherever it acts: comments, sharing, activity."
   - A Host role fieldset of three `radioCards()` cards in a `ui-radio-group` (name `hostRole`, Member checked).
   - The footer reads "You issue its token on the next page.", with `uiButtonAwaitingUpgrade()` "Create agent": `button.action` in `ui-button`, disabled until People's entry has upgraded the elements. Until then a `.callout.script-note` under the choices says the button turns on once the page's script loads, and to reload if it stays off.

**Kind.** `ActorListing` carries no `kind`. Take it from `directory(env).named(ids)` for the listed IDs, in the same call that names `revokedBy`, so People agrees with Share, comments and Activity. `NamedActor.kind` is `agent` for an actor that holds a token and never signed in through Access, and `person` otherwise. One case reads wrong there: an actor created on this page that has no token yet. When `accessLinked` is false and `named()` says person, show no kind chip in the list. On the person page, the facts line reads "No sign-in or token yet" in place of the kind (mock `person-agent.html`). _(seam: `ActorListing.kind`, or a stored kind set at creation, would remove the inference.)_

## One person: `/people/{act}`

Title: the label, with no head actions; the frame's bar carries "Back to People" (`backToPeople` in `people.ts`). Then:

1. **Facts line** `p.person-facts`: `actor-kind` (Person or Agent), the status (Active, or "Disabled {day}"), "Added {day}", then the `act_` ID in `code.mono` (`renderFacts` in `people.ts`).
2. **Flash** callout, from `?done=` or `?error=`.
3. When disabled, a `.callout.is-attention`: "Disabled on {day}. No sign-in, token or connection works for {label} until you enable them." It is left out when the `done=disabled` flash already says so.
4. **Token panel**, only in the 200 answer to an issue (see below).
   When the actor is disabled, the Enable panel (item 8) moves here, above Host role, because it is the one thing to do.
5. **Host role** (`form.panel`, POST `…/role`): a fieldset with the legend "Host role" and the hint "What {label} may do on this host as a whole. Their access to each artifact is set by sharing, and doesn’t change here." Then three `radioCards()` cards in a `ui-radio-group` with name `role`, the current role checked:
   - Member: "Opens what is shared with them."
   - Creator: "Also creates artifacts."
   - Admin: "Also manages people, tokens and connections."

   The footer reads "Takes effect on their next request.", with `button.secondary` "Save role" in `ui-button`, disabled with the same note as Create agent until People's entry runs, and marked `data-agent-confirm`. It is secondary so the action the person's state calls for (Issue token, Enable) holds the page's one ink button. Saving the role already held still posts; it answers `?done=role` and changes nothing.

6. **Tokens** (`section.panel`):
   - Head "Tokens", with the hint "A `pat_` token lets a program act as {label} over HTTP and MCP. Bricole shows a token once, when you issue it, and keeps only its digest."
   - Then `ul.cred-rows`, one `li.cred-row` per live token: the `tok_` ID in `code`, "Issued {day}", and a form with `button.secondary.is-small` "Revoke" (visually hidden: " token {tok_}"). There is no confirmation, as Disconnect on Connected agents has none.
   - With no tokens: `p.cred-empty` "No working tokens. Issue one to let a program act as {label}."
   - The footer is a form: "Revoking one stops its next request. Other tokens keep working." with "Issue token", which is `.action` when there are no tokens and `.secondary` otherwise, and disabled while the actor is disabled, when the footer text reads "Enable {label} before issuing a token." instead.
   - `listTokens` lists live tokens only, so revoked tokens never show.
7. **Connected agents** (`section.panel`). For an agent with no connections, live or revoked, the panel is left out: a program acts by token and has no one to consent for it.
   - Head "Connected agents", with the hint "The apps {label} allowed to act as them, with the permissions each holds."
   - One row per connection whose `revokedAt` is null:
     - The app name: `clientName()` as `connections.ts` uses it, so a product label, or "An app from {domain}".
     - Where it reaches: "on this host" for `<origin>/mcp`, "at `/a/{art_…}`" for an artifact's server, or "at `{resource}`" for anything else. Never an artifact's title, which the admin may not be allowed to see.
     - The scopes as `code`.
     - "Connected {day}", then "Last used {day}" or "Not used yet", then the `con_` ID.
     - "Revoke" (visually hidden: " {app}, connected {day}").
   - With none: "No live connections. When {label} allows an app such as Claude Code to act as them, it appears here."
   - Revoked connections sit in `details.cred-past`, summary "1 revoked connection" or "{n} revoked connections", closed by default. Each reads "Revoked {day} by {label}". When `revokedBy` is null, it reads "Revoked {day} by the operator or a disable".
   - When live ones exist, the footer reads "An app connects again only through {label}’s consent." with `a.secondary` "Revoke all…" to the confirmation.
8. **Access**, last on the page:
   - When enabled: `section.panel.is-danger` with a panel-row, heading "Disable {label}" and the hint "Ends every session, token and connection that acts as them, from its next request, so there’s no need to revoke them first. Their sharing stays as it is." Then `a.secondary` "Disable…" to the confirmation. The red button lives only on the confirmation, as Delete does.
   - When disabled: `form.panel` with heading "Enable {label}". The hint reads "They can sign in again. Their agents connect again through consent." for a person, or "It can act again once you issue it a new token." for an agent, followed by " Nothing the disable revoked comes back." Then `button.secondary` "Enable", with no confirmation.

## Destructive actions without JavaScript

The pattern is Delete's (`deletion.ts`): a GET page that is the confirmation, then a POST that acts. Each page is drawn in the section frame with `narrow`, its head `{ title, lede }`, then `form.panel.is-danger` with "What happens" and a `.consequences` list (`partIcons.alert` for losses, `partIcons.info` for what stays). The footer holds `a.secondary` "Cancel" back to the person, then `button.danger-action`. Below 40rem the actions stack, Cancel last.

| Action                   | Title                               | Lede                                                                     | Consequences                                                                                                                                                                                                                                                                                                                                  | Button                                                             |
| ------------------------ | ----------------------------------- | ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Disable                  | Disable {label}?                    | This signs them out of this host and stops everything that acts as them. | Every browser session, `pat_` token and connected agent of {label} stops working on its next request. / {label} can’t sign in until an admin enables them again. / Their sharing on each artifact stays. Enabling them later brings back sign-in, not the tokens or connections. When it is you, the first line adds: "You’ll be signed out." | Disable {label}                                                    |
| Revoke all connections   | Revoke every connection of {label}? | Each app they allowed loses access on its next request.                  | {n} connected agents stop working: {app names}. / {label} can still sign in, and can allow an app again from the app itself. / Tokens aren’t affected. Revoke those one at a time above.                                                                                                                                                      | Revoke {n} connections                                             |
| Drop your own admin role | Stop being an admin?                | You’re changing your own host role to {Role}.                            | You lose this page, and every admin action, on your next request. / Only another admin, or the operator token, can make you an admin again.                                                                                                                                                                                                   | Change my role to {Role} (the form carries `role` and `confirm=1`) |

Single revokes (one token or one connection) and role changes for other people take one click. They match Connected agents, where Disconnect takes one click.

## Token shown once

`POST /people/{act}/tokens` calls `issueToken`, then `listTokens` as the viewer: a viewer whose credential reads are refused gets the not-found page, not the token. It answers **200** with the token receipt, a page of its own: the person's head and facts, then the `section.panel.token-once` panel, and nothing else. It holds no form, so neither Host role nor the token list is on it:

- Heading: "Copy the new token now".
- Hint: "This is the only time Bricole shows it. Store it where the program reads its secrets. If it’s lost, revoke it and issue another."
- The token in the artifact page's copyable field: `div.copyable[role=group] > code#issued-token + button.copy[data-copy=issued-token][hidden]`, from `copyable()` in `page-parts.ts`. Without script, `user-select: all` selects the whole token in one click. The shell's copy script reveals the button.
- "Click the token once to select all of it. On {label}’s page it’s listed as `{tok_}`."
- Footer: "Reloading this page issues another token.", then `a.action` "I’ve stored it" to `/people/{act}`. It is a GET, so the page the admin ends on can be reloaded safely, and it is where the token list and every other control are.

The secret never travels in a URL, a redirect, a cookie or a log line. The response is `no-store` with `Referrer-Policy: no-referrer`. That policy is why the receipt has no form: under `no-referrer` a browser sends a form's POST with `Origin: null`, which the CSRF check refuses, so any revoke or role form here would always fail. A reload asks the browser to resend the form, and resending issues a second token. That token is listed and can be revoked; the page cannot prevent it without storing the secret, which it must not.

## Copy: flashes after a 303

The route reads only these keys. It never echoes query text: `{label}` comes from the directory, and counts are parsed as integers.

| Query                                  | Kind   | Text                                                                                                                                                                  |
| -------------------------------------- | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `done=created`                         | status | {label} was added as a {role}. Issue it a token so it can act.                                                                                                        |
| `done=role`                            | status | {label} is now a {role}. It takes effect on their next request.                                                                                                       |
| `done=token-revoked`                   | status | Token revoked. Its next request is refused.                                                                                                                           |
| `done=connection-revoked`              | status | Connection revoked. That app’s next request is refused.                                                                                                               |
| `done=connections-revoked&count=n`     | status | {n} connections revoked.                                                                                                                                              |
| `done=disabled&connections=n&tokens=m` | status | {label} is disabled. {n connections} and {m tokens} stopped working. Enable them below to restore sign-in. Write "no tokens" for zero.                                |
| `done=enabled`                         | status | {label} can sign in again.                                                                                                                                            |
| `error=last-admin`                     | alert  | You’re the only admin, so you can’t stop being one. Make someone else an admin first. For another actor: {label} is the only admin. Make someone else an admin first. |
| `error=disabled`                       | alert  | {label} is disabled. Enable them before issuing a token.                                                                                                              |
| `error=gone`                           | alert  | That was already revoked. The lists below are current.                                                                                                                |
| `error=label` (on `/people`)           | alert  | Give the agent a name, up to 200 characters.                                                                                                                          |
| `error=expired`                        | alert  | That form had expired, so nothing changed. Try again.                                                                                                                 |
| `error=unavailable`                    | alert  | Bricole couldn’t save that just now. Nothing changed; try again in a moment.                                                                                          |

A success flash is `div.callout.flash[role=status]` with `partIcons.check`. An error flash is `div.callout.is-error.flash[role=alert]` with `partIcons.alert`. The flash comes after the page head and before the panels.

- **Refusals.** Map each operation's refusal to a key:
  - `forbidden` from a write can mean two things. The operation refused this change (the last admin, a disabled actor), or the viewer stopped being an admin between the page load and the write. The handlers answer both as `forbidden`. On `forbidden`, the route calls `listActors` once more. If that is also refused, the viewer is no longer an admin: answer the not-found page. Otherwise map it: `setHostRole` and `disableActor` give `last-admin`, and `issueToken` gives `disabled`. _(seam: a distinct refusal code for the last-admin and disabled rules would remove the second call.)_
  - `not-found` on a token or connection is `gone`.
  - `csrf` is `expired`.
  - `invalid-request` on create is `label`.
  - `unavailable` is `unavailable`.
- **List unavailable.** When `listActors` answers `unavailable` on GET `/people`, answer 503 with the page head (no actions) and the alert "People couldn’t load. Reload the page in a moment; nothing was changed." (mock `people-unavailable.html`). On the person page, a failed `listTokens` or `listConnections` replaces only that panel's rows with `p.cred-empty`: "Tokens couldn’t load. Reload to try again." or "Connections couldn’t load. Reload to try again."

## States (mocks)

`people.html` (the list), `people-first-run.html`, `people-unavailable.html`, `person-agent.html` (created, no token), `person-token-issued.html`, `person-person.html` (role saved, live and revoked connections), `person-last-admin.html` (refused), `person-disabled.html`, `confirm-disable.html`, `confirm-revoke-all.html`, `confirm-self-demote.html`, `not-available.html`. All are in `apps/host/.impeccable/mocks/admin/`.

## Accessibility and no-JavaScript

- Every control is a link or a form button. No popover or dialog. The role forms need People's entry: UI SDK's radio group submits the role, so Create agent and Save role stay disabled, with a note saying why, until it loads. The other forms keep native inputs and submit buttons.
- One `h1` per page. Panels use `h2`, or a `legend` for the role fieldset. The list's `ul` is labelled by a visually hidden `h2#people-list-title` "People". The list head is `aria-hidden`, as on the home.
- Buttons that repeat ("Revoke") carry a visually hidden suffix naming their target. The row link is the row's only link, and the row takes the focus ring (`.list-row:has(.row-link:focus-visible)`).
- Role cards are UI SDK radios: one tab stop, arrow keys between cards, each card named by its label with its hint as the description. Focus shows on the card, and the checked card gets the ink border, never green alone.
- Status, kind and disabled state are words. Color only reinforces them. Contrast inherits the tokens, in both schemes.
- Below 40rem: list facts wrap under the name, role cards stack, panel actions take full width, and confirmation buttons stack with Cancel last.

## Not on this page

- **Listing backfill** (`backfillListing`, `host.maintain`) stays an operator action over HTTP (`POST /admin/listing/backfill`) or with an admin's token. It repairs a fault by `art_` ID rather than managing people (see Open decisions).
- Inviting a person who has not signed in, groups and SCIM (not decided).
- A host-wide activity feed (out of scope). The person page's credentials are the current state, not a history.

## Seams for other territories

- `ActorListing` has no `kind` (a protocol change): the page infers it from `accessLinked`.
- There is no single-actor read: GET `/people/{act}` calls `listActors` and picks one row. That is fine at a small team's size; a `getActor` would remove the scan.
- `bun run admin role … admin` could print "Open {BRICOLE_URL}/people" so the first admin finds the page (`tools/admin.ts`).
- `copyable()` moves from `artifact.ts` to `page-parts.ts`, the second owner the earlier note waited for.

## Open decisions

1. **Where the page is reached.** Settled: the account menu's Admin row and one Admin panel on Settings open `/usage`; the Usage half was removed and later restored. There is still no host bar item.
2. **Confirmation for destructive actions.**
   - Recommended: a confirmation page only for the three actions that take away several things or can't be redone from the page: Disable, Revoke all connections, and dropping your own admin role. Single revokes take one click, as Disconnect does on Connected agents.
   - Alternative: a confirmation page for every revoke as well, which is safer and slower.
3. **Listing backfill.**
   - Recommended: keep it off the page, as an operator or API action. It is repair work by `art_` ID, not people management.
   - Alternative: a small "Maintenance" panel with a textarea of IDs, posting to `backfillListing`.
4. **Creating actors.**
   - Recommended: the page creates agents only. People appear when they first sign in, so a pre-created person actor would duplicate the one their sign-in creates.
   - Alternative: let the admin create any actor with a role ahead of time. That only makes sense once pending people can link a sign-in to a pre-created actor.
5. **Route name.**
   - Recommended: `/people`, named for what the admin manages.
   - Alternative: `/host/people`, which reserves `/host/*` for a later host activity feed and host settings.
