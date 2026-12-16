import {
  ActorId,
  ConnectionId,
  TokenId,
  type ActorListing,
  type ConnectionListing,
  type HostAdmission,
} from "@bricole/protocol";
import { afterAll, describe, expect, spyOn, test } from "bun:test";
import {
  listFlash,
  personFlash,
  renderConfirmDisable,
  renderConfirmOpen,
  renderConfirmRevokeAll,
  renderConfirmSelfDemote,
  renderPeoplePage,
  renderPeopleUnavailable,
  renderPersonPage,
  renderTokenReceipt,
  afterForbidden,
  peoplePages,
  readRefusal,
  type PersonPage,
} from "./people";
import { partIcons } from "./page-parts";

// The People page: what the pages say, what each form posts, and that nothing from the query or a
// label is unescaped. The route refusals that read no directory, or one that throws, are requested
// here; those that need a signed-in actor (a non-admin's not-found, the token receipt) are checked
// on the local Worker.

const origin = "https://host.example";
const ines = ActorId.parse(`act_${"i".repeat(26)}`);
const sam = ActorId.parse(`act_${"s".repeat(26)}`);
const bot = ActorId.parse(`act_${"b".repeat(26)}`);
const hostile = `"><script>alert(1)</script>`;

function actor(id: ActorId, label: string, fields: Partial<ActorListing> = {}): ActorListing {
  return {
    id,
    label,
    canCreate: false,
    hostRole: "member",
    accessLinked: true,
    createdAt: "2026-10-02T09:12:00.000Z",
    disabledAt: null,
    ...fields,
  };
}

function connection(suffix: string, fields: Partial<ConnectionListing> = {}): ConnectionListing {
  return {
    id: ConnectionId.parse(`con_${suffix.repeat(26)}`),
    clientId: "https://claude.ai/oauth/claude-code-client-metadata",
    clientDomain: "claude.ai",
    clientName: "Claude Code",
    redirectHost: "localhost",
    scopes: ["bricole:read", "bricole:write"],
    resource: `${origin}/mcp`,
    createdAt: "2026-11-12T09:00:00.000Z",
    lastUsedAt: null,
    revokedAt: null,
    revokedBy: null,
    ...fields,
  };
}

const admin = actor(ines, "Ines Moreau", { hostRole: "admin", canCreate: true });

const person = (fields: Partial<PersonPage>): string =>
  renderPersonPage({
    viewer: ines,
    actorLabel: "Ines Moreau",
    origin,
    csrf: "csrf-token",
    target: actor(sam, "Sam Rivera", { hostRole: "creator", canCreate: true }),
    kind: "person",
    tokens: [],
    connections: [],
    labels: new Map([[ines, "Ines Moreau"]]),
    ...fields,
  });

/** The note a role form shows until People's entry enables its button. */
const scriptNote = (action: string): string =>
  `<div class="callout script-note" data-awaits-upgrade>${partIcons.info}<p>${action} turns on once this page’s script loads. If it stays off, reload the page.</p></div>`;

/** The one form in `html` whose opening tag contains `marker`, up to its closing tag. */
function formWith(html: string, marker: string): string {
  const start = html.lastIndexOf("<form", html.indexOf(marker));
  expect(start).toBeGreaterThanOrEqual(0);
  return html.slice(start, html.indexOf("</form>", start));
}

describe("the list", () => {
  test("names the first admin's situation, without a filter for one row", () => {
    const html = renderPeoplePage({
      viewer: ines,
      actorLabel: "Ines Moreau",
      csrf: "c",
      actors: [admin],
      kinds: new Map(),
    });
    expect(html).toContain("You’re this host’s first admin.");
    expect(html).not.toContain("host-filter-input");
    expect(html).toContain('<span class="person-you">(you)</span>');
    expect(html).toContain(
      '<form class="panel add-agent" id="add-agent" method="post" action="/people"',
    );
    // UI SDK's radio group submits hostRole; Member is checked before it upgrades.
    expect(html).toContain(
      'name="hostRole" default-value="member" aria-labelledby="add-agent-role"',
    );
    expect(html).toContain(
      '<ui-radio class="radio-card" value="member" aria-labelledby="hostRole-choice-member" aria-describedby="hostRole-choice-member-hint" data-checked>',
    );
    expect(html).toContain(
      '<ui-field-label data-slot="field-label" id="agent-name-label">Name</ui-field-label>',
    );
    // Named and described from the server, before UI SDK's field upgrades.
    expect(html).toContain(
      'id="agent-name" aria-labelledby="agent-name-label" aria-describedby="agent-name-hint" name="label"',
    );
    expect(html).toContain(
      '<ui-button disabled data-awaits-upgrade><button class="action" type="submit" disabled>Create agent</button>',
    );
  });

  test("without its script, each role form says why its button is off", () => {
    const list = renderPeoplePage({
      viewer: ines,
      actorLabel: "Ines Moreau",
      csrf: "c",
      actors: [admin],
      kinds: new Map(),
    });
    expect(list).not.toContain("<script");
    const addAgent = formWith(list, 'id="add-agent"');
    expect(addAgent).toContain(scriptNote("Create agent"));
    expect(addAgent).toContain(
      '<ui-button disabled data-awaits-upgrade><button class="action" type="submit" disabled>Create agent</button>',
    );
    const role = formWith(person({}), `action="/people/${sam}/role"`);
    expect(role).toContain(scriptNote("Save role"));
    expect(role).toMatch(
      /<ui-button disabled data-awaits-upgrade><button [^>]* disabled>Save role/,
    );
    // With the entry linked the note is still in the markup: the entry removes it once it runs.
    const linked = person({ assets: { scriptSrc: "/assets/people.js", styleHrefs: [] } });
    expect(formWith(linked, `action="/people/${sam}/role"`)).toContain(scriptNote("Save role"));
  });

  test("rows carry role, status, kind and a link, filtered once there are two", () => {
    const html = renderPeoplePage({
      viewer: ines,
      actorLabel: "Ines Moreau",
      csrf: "c",
      actors: [
        admin,
        actor(bot, hostile, { hostRole: "creator", disabledAt: "2026-11-20T10:00:00.000Z" }),
      ],
      kinds: new Map([[bot, "agent"]]),
      assets: { scriptSrc: "/assets/library.js", styleHrefs: [] },
    });
    expect(html).toContain("You’re the only admin, so you can’t stop being one");
    expect(html).toContain('id="host-filter-input"');
    expect(html).toContain("data-filter-empty hidden>No one matches.");
    expect(html).toContain('<li class="list-row is-disabled">');
    expect(html).toContain('<span class="avatar is-agent" aria-hidden="true">');
    expect(html).toContain('<span class="actor-kind">Agent</span>');
    expect(html).toContain('<span class="status is-off">Disabled</span>');
    expect(html).toContain(`href="/people/${bot}"`);
    expect(html).not.toContain(hostile);
  });

  test("a second admin removes the only-admin note", () => {
    const html = renderPeoplePage({
      viewer: ines,
      actorLabel: "Ines Moreau",
      csrf: "c",
      actors: [admin, actor(sam, "Sam Rivera", { hostRole: "admin" })],
      kinds: new Map(),
    });
    expect(html).not.toContain(`class="callout first-run"`);
  });

  test("a list that did not load says so, with nothing to act on", () => {
    const html = renderPeopleUnavailable("Ines Moreau");
    expect(html).toContain("<title>People couldn’t load.");
    expect(html).toContain('<div class="callout is-error flash" role="alert">');
    expect(html).toContain(
      "People couldn’t load. Reload the page in a moment; nothing was changed.",
    );
    expect(html).not.toContain('id="add-agent"');
    expect(html).not.toContain('class="page-actions"');
  });

  test("only the list's own keys flash, and Who can sign in's sit in its section", () => {
    expect(signInFlash({ error: "label" })?.text).toBe(
      "Give the agent a name, up to 200 characters.",
    );
    expect(signInFlash({ error: "label" })?.section).toBeUndefined();
    expect(signInFlash({ error: "expired" })?.kind).toBe("alert");
    expect(signInFlash({ error: "expired" })?.section).toBeUndefined();
    expect(signInFlash({ error: "expired", at: "sign-in" })?.section).toBe("sign-in");
    expect(signInFlash({ error: "unavailable", at: hostile })?.section).toBeUndefined();
    expect(signInFlash({ done: "admitted" })).toEqual({
      kind: "status",
      key: "admitted",
      text: "Admitted. Send them this host’s address; Bricole doesn’t email them.",
      section: "sign-in",
    });
    expect(signInFlash({ done: "domain-admitted" })?.text).toStartWith(
      "Everyone at that domain can now sign in.",
    );
    expect(signInFlash({ done: "already-admitted" })?.kind).toBe("status");
    expect(signInFlash({ done: "admission-removed" })?.text).toContain("until you disable them");
    expect(signInFlash({ done: "opened" })?.section).toBe("sign-in");
    expect(signInFlash({ done: "invite-only" })?.section).toBe("sign-in");
    expect(signInFlash({ error: "entry" })?.kind).toBe("alert");
    expect(signInFlash({ error: "entry-gone" })?.text).toBe(
      "That was already removed. The list below is current.",
    );
    expect(signInFlash({ error: hostile })).toBeUndefined();
    expect(signInFlash({ done: hostile })).toBeUndefined();
  });
});

const signInFlash = (query: Record<string, string>) => listFlash(new URLSearchParams(query));

const admission = (fields: Partial<HostAdmission> = {}): HostAdmission => ({
  mode: "invite",
  entries: [],
  ...fields,
});

const list = (
  state: HostAdmission | "unavailable" | undefined,
  fields: Partial<Parameters<typeof renderPeoplePage>[0]> = {},
) =>
  renderPeoplePage({
    viewer: ines,
    actorLabel: "Ines Moreau",
    csrf: "csrf-token",
    actors: [admin],
    kinds: new Map(),
    ...(state === undefined ? {} : { admission: { state, origin } }),
    ...fields,
  });

describe("who can sign in", () => {
  test("a host that does not sign in by email shows no section and the old wording", () => {
    const html = list(undefined);
    expect(html).not.toContain('id="sign-in"');
    expect(html).not.toContain("/people/admission");
    expect(html).toContain("Teammates appear here the first time they sign in, as members.");
    expect(html).toContain(
      "People don’t need adding: they appear here the first time they sign in.",
    );
  });

  test("invite only, empty: the mode, the form, what to do next, and the invite wording", () => {
    const html = list(admission());
    expect(html).toContain(
      '<div class="sign-in" id="sign-in"><section class="panel" aria-labelledby="sign-in-title">',
    );
    expect(html).toContain("<strong>Only people you admit.</strong>");
    expect(html).toContain('href="/people/admission/open">Open to everyone…');
    const add = formWith(html, 'action="/people/admission"');
    expect(add).toContain('name="csrf" value="csrf-token"');
    // An @domain is no email address, so the field is text that asks for an email keyboard.
    expect(add).toContain('name="entry" type="text" inputmode="email" autocapitalize="none"');
    expect(add).toContain('<button class="secondary" type="submit">Admit</button>');
    expect(add).toContain(
      '<ui-field-label data-slot="field-label" id="sign-in-entry-label">Admit an email address or @domain</ui-field-label>',
    );
    expect(add).toContain('id="sign-in-entry" aria-labelledby="sign-in-entry-label" name="entry"');
    expect(html).toContain("No one admitted yet.");
    expect(html).toContain(`Share <code>${origin}</code> with them`);
    expect(html).toContain("Admit your teammates’ email addresses under Who can sign in");
    expect(html).toContain("People aren’t added here: admit their email address above");
    // Who can sign in comes after the list and before Add an agent.
    expect(html.indexOf('id="sign-in"')).toBeGreaterThan(html.indexOf('class="people-items"'));
    expect(html.indexOf('id="sign-in"')).toBeLessThan(html.indexOf('id="add-agent"'));
  });

  test("entries newest first, each with who added it and its own Remove", () => {
    const html = list(
      admission({
        entries: [
          { entry: "@example.com", addedBy: null, addedAt: "2026-12-01T09:00:00.000Z" },
          { entry: "sam@example.org", addedBy: ines, addedAt: "2026-12-08T09:00:00.000Z" },
          { entry: "o'neil&co@example.net", addedBy: bot, addedAt: "2026-12-09T09:00:00.000Z" },
        ],
      }),
      { actors: [admin, actor(bot, hostile)] },
    );
    const order = ["o&#39;neil&amp;co@example.net", "sam@example.org", "@example.com"].map(
      (entry) => html.indexOf(`<strong>${entry}</strong>`),
    );
    expect(order.every((at) => at > 0)).toBe(true);
    expect(order).toEqual(order.toSorted((a, b) => a - b));
    expect(html).toContain(
      '<strong>@example.com</strong> <span class="muted">everyone at this domain</span>',
    );
    expect(html).toContain("by the operator</span>");
    expect(html).toContain("by Ines Moreau</span>");
    expect(html).not.toContain(hostile);
    const remove = formWith(html, 'data-agent-confirm="Removes sam@example.org');
    expect(remove).toContain('action="/people/admission/remove"');
    expect(remove).toContain('name="entry" value="sam@example.org"');
    expect(remove).toContain('<span class="visually-hidden"> sam@example.org</span>');
    expect(html).toContain('name="entry" value="o&#39;neil&amp;co@example.net"');
    expect(html).not.toContain("No one admitted");
  });

  test("a long list folds past the first dozen", () => {
    const entries = Array.from({ length: 15 }, (_, n) => ({
      entry: `person${n}@example.com`,
      addedBy: ines,
      addedAt: `2026-12-${String(n + 1).padStart(2, "0")}T09:00:00.000Z`,
    }));
    const html = list(admission({ entries }));
    expect(html).toContain('<details class="cred-past sign-in-more">');
    expect(html).toContain("3 more</summary>");
    // The three oldest are the folded ones.
    const folded = html.slice(html.indexOf('<details class="cred-past sign-in-more">'));
    for (const n of [0, 1, 2]) expect(folded).toContain(`person${n}@example.com`);
    expect(folded).not.toContain("person3@example.com");
  });

  test("open: the way back to invite only posts at once, and the old wording returns", () => {
    const html = list(admission({ mode: "open" }));
    expect(html).toContain("<strong>Anyone with an email address.</strong>");
    const back = formWith(html, 'action="/people/admission/mode"');
    expect(back).toContain('name="mode" value="invite"');
    expect(back).toContain("Make invite only");
    expect(html).not.toContain("/people/admission/open");
    expect(html).toContain("While sign-in is open, nobody needs to be.");
    expect(html).toContain("Teammates appear here the first time they sign in, as members.");
  });

  test("a read that failed costs only the section, and claims no mode", () => {
    const html = list("unavailable");
    expect(html).toContain("People aren’t added here: they appear the first time they sign in.");
    expect(html).not.toContain("admit their email address above");
    expect(html).not.toContain("Admit your teammates’ email addresses");
    expect(html).toContain("Who can sign in couldn’t load. Reload to try again.");
    expect(html).not.toContain('action="/people/admission"');
    expect(html).toContain('id="add-agent"');
  });

  test("its flash sits in the section, and the title still leads with it", () => {
    const html = list(admission(), {
      flash: listFlash(new URLSearchParams({ done: "admitted" })),
    });
    expect(html).toContain("<title>Admitted. Send them");
    const section = html.slice(html.indexOf('id="sign-in"'));
    expect(section).toContain('<div class="callout flash" role="status">');
    const beforeSection = html.slice(html.indexOf("<main"), html.indexOf('id="sign-in"'));
    expect(beforeSection).not.toContain('class="callout flash"');
  });

  test("opening sign-in is confirmed on a page of its own", () => {
    const html = renderConfirmOpen({ actorLabel: "Ines Moreau", csrf: "csrf-token" });
    expect(html).toContain("Open sign-in to everyone?");
    const form = formWith(html, 'action="/people/admission/mode"');
    expect(form).toContain('name="mode" value="open"');
    expect(form).toContain('name="confirm" value="1"');
    expect(form).toContain('href="/people#sign-in">Cancel');
    expect(form).toContain("keep signing in after you make it invite only again");
    expect(form).toContain("Any email address can ask for a sign-in code");
    expect(form).toContain("opening sign-in grants no one a new role");
    expect(form).not.toContain("Newcomers");
  });
});

describe("one person", () => {
  test("a live person: role checked, empty tokens with the ink Issue, live and revoked connections", () => {
    const html = person({
      connections: [
        connection("a", { lastUsedAt: "2026-11-27T10:00:00.000Z" }),
        connection("c", {
          clientId: "https://tools.example.net/client.json",
          clientDomain: "tools.example.net",
          clientName: hostile,
          resource: `${origin}/a/art_${"q".repeat(26)}/mcp`,
          revokedAt: "2026-10-30T10:00:00.000Z",
          revokedBy: ines,
        }),
        connection("d", { revokedAt: "2026-10-31T10:00:00.000Z" }),
      ],
    });
    expect(html).toContain(
      '<span class="actor-kind">Person</span><span class="status">Active</span>',
    );
    expect(html).toContain('name="role" default-value="creator" aria-labelledby="role-title"');
    expect(html).toContain(`action="/people/${sam}/tokens"`);
    expect(html).toContain(
      '<ui-button><button class="action" type="submit">Issue token</button></ui-button>',
    );
    expect(html).toContain(
      'id="role-choice-admin-hint" aria-hidden="true">Also manages people, tokens and connections.',
    );
    expect(html).toContain(
      'type="submit" data-agent-confirm="Saves Sam Rivera’s host role, which changes what they may do on this host from their next request." disabled>Save role</button>',
    );
    // Every revoke waits for the person when an agent in the browser asks for it.
    expect(html).toContain(
      `action="/people/${sam}/connections/con_${"a".repeat(26)}/revoke" data-agent-confirm="Revokes Claude Code’s connection as Sam Rivera. It stops working on its next request.">`,
    );
    expect(html).toContain('<strong>Claude Code</strong> <span class="muted">on this host</span>');
    expect(html).toContain("Last used Nov 27, 2026");
    expect(html).toContain(`action="/people/${sam}/connections/con_${"a".repeat(26)}/revoke"`);
    expect(html).toContain("2 revoked connections");
    expect(html).toContain("An app from tools.example.net");
    expect(html).toContain(`at <code>/a/art_${"q".repeat(26)}</code>`);
    expect(html).toContain("Revoked Oct 30, 2026 by Ines Moreau");
    expect(html).toContain("by the operator or a disable");
    expect(html).toContain(`href="/people/${sam}/connections/revoke">Revoke all…`);
    expect(html).toContain(`href="/people/${sam}/disable">Disable…`);
    expect(html).not.toContain(hostile);
  });

  test("a sign-in by the host's own CLI client reads as Bricole CLI, on this host", () => {
    const cli = "cli0client0id0x";
    const signedIn = connection("c", {
      clientId: cli,
      clientDomain: null,
      clientName: "Bricole CLI",
      redirectHost: "127.0.0.1",
      resource: `${origin}/api`,
    });
    const html = person({ connections: [signedIn], cliClient: cli });
    expect(html).toContain('<strong>Bricole CLI</strong> <span class="muted">on this host</span>');
    expect(html).toContain("Revokes Bricole CLI’s connection as Sam Rivera.");
    expect(html).not.toContain(`${origin}/api`);
    // Before the host recorded its client, the same row is named by its ID like any other.
    expect(person({ connections: [signedIn] })).toContain(`An app from ${cli}`);
  });

  test("an actor created here reads as neither kind and has no connections panel", () => {
    const html = person({ target: actor(bot, "Release bot", { accessLinked: false }) });
    expect(html).toContain("<span>No sign-in or token yet</span>");
    expect(html).not.toContain("connections-title");
  });

  test("a just-issued token shows once, on a receipt with no form to post", () => {
    const tokenId = TokenId.parse(`tok_${"n".repeat(26)}`);
    const html = renderTokenReceipt({
      actorLabel: "Ines Moreau",
      target: actor(bot, "Release bot", { accessLinked: false }),
      kind: "agent",
      issued: { token: "pat_fictional-token-for-the-test", tokenId },
    });
    expect(html).toContain("Copy the new token now");
    expect(html).toContain('<code id="issued-token">pat_fictional-token-for-the-test</code>');
    expect(html).toContain('data-copy="issued-token"');
    // The agent bridge on the page lists nothing in the token's panel.
    expect(html).toContain('aria-labelledby="token-once-title" data-agent-hidden>');
    expect(html).toContain(`listed as <code class="mono">${tokenId}</code>`);
    expect(html).toContain(`<a class="action" href="/people/${bot}">I’ve stored it</a>`);
    // Sent with no referrer, a form here would post Origin: null, which CSRF refuses.
    expect(html).not.toContain("<form");
  });

  test("a disabled actor: Enable first, Issue disabled, no Disable panel", () => {
    const html = person({
      target: actor(sam, "Sam Rivera", { disabledAt: "2026-11-20T10:00:00.000Z" }),
    });
    expect(html).toContain("Disabled Nov 20, 2026");
    expect(html).toContain("Disabled on Nov 20, 2026. No sign-in, token or connection works");
    expect(html.indexOf("enable-title")).toBeLessThan(html.indexOf("role-title"));
    expect(html).toContain("Enable Sam Rivera before issuing a token.");
    expect(html).toContain('type="submit" disabled>Issue token');
    expect(html).toContain("<ui-button disabled><button");
    expect(html).not.toContain("disable-title");
  });

  test("a panel that did not load says so and the page stands", () => {
    const html = person({ tokens: undefined, connections: undefined });
    expect(html).toContain("Tokens couldn’t load. Reload to try again.");
    expect(html).toContain("Connections couldn’t load. Reload to try again.");
  });
});

describe("flashes", () => {
  const target = actor(sam, hostile, { hostRole: "admin" });
  const flash = (query: string, viewer = ines) =>
    personFlash(new URLSearchParams(query), target, viewer);

  test("say what changed, with counts in words", () => {
    expect(flash("done=role")?.text).toBe(
      `${hostile} is now an admin. It takes effect on their next request.`,
    );
    expect(flash("done=disabled&connections=1&tokens=0")?.text).toContain(
      "is disabled. 1 connection and no tokens stopped working.",
    );
    expect(flash("done=disabled&connections=0&tokens=2")?.text).toContain(
      "No connections and 2 tokens stopped working.",
    );
    expect(flash("done=connections-revoked&count=1")?.text).toBe("1 connection revoked.");
  });

  test("lead the title, since a status present at load may go unread, and escape the label", () => {
    const html = person({ target, flash: flash("done=role") });
    const said =
      "&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt; is now an admin. It takes effect on their next request.";
    expect(html).toContain(
      `<title>${said} &quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt; · Bricole</title>`,
    );
    expect(html).toContain(`<div class="callout flash" role="status">`);
    expect(html).toContain(`<p>${said}</p>`);
    expect(html).not.toContain(hostile);
  });

  test("read only known keys and integer counts", () => {
    expect(flash("done=connections-revoked&count=2%3Cb%3E")).toBeUndefined();
    expect(flash(`done=${encodeURIComponent(hostile)}`)).toBeUndefined();
    expect(flash("error=gone")?.kind).toBe("alert");
  });

  test("the last admin reads in the first person for yourself", () => {
    expect(flash("error=last-admin", sam)?.text).toStartWith("You’re the only admin");
    expect(flash("error=last-admin")?.text).toContain("is the only admin.");
  });
});

describe("confirmations", () => {
  const target = actor(sam, "Sam Rivera");

  test("disable posts to its route, Cancel back, and warns yourself", () => {
    const html = renderConfirmDisable({ actorLabel: "Ines", target, self: true, csrf: "c" });
    expect(html).toContain("<h1>Disable Sam Rivera?</h1>");
    expect(html).toContain(
      `<form class="panel is-danger" method="post" action="/people/${sam}/disable" data-agent-confirm="Disables Sam Rivera: every session, token and connection acting as them stops working.">`,
    );
    expect(html).toContain(`<a class="secondary" href="/people/${sam}">Cancel</a>`);
    expect(html).toContain("You’ll be signed out.");
    expect(html).toContain(
      '<ui-button><button class="danger-action" type="submit">Disable Sam Rivera</button></ui-button>',
    );
  });

  test("revoke all names each app once and counts the connections", () => {
    const html = renderConfirmRevokeAll({
      actorLabel: "Ines",
      target,
      csrf: "c",
      apps: ["Claude Code", "Codex", "Claude Code"],
    });
    expect(html).toContain("3 connected agents stop working: Claude Code and Codex.");
    expect(html).toContain("Revoke 3 connections</button>");
  });

  test("dropping your own admin role carries the role and the confirmation", () => {
    const html = renderConfirmSelfDemote({
      actorLabel: "Ines",
      actor: ines,
      csrf: "c",
      to: "creator",
    });
    expect(html).toContain("You’re changing your own host role to Creator.");
    expect(html).toContain(
      '<input type="hidden" name="role" value="creator"><input type="hidden" name="confirm" value="1">',
    );
    expect(html).toContain(`action="/people/${ines}/role"`);
  });
});

const refused = (error: string) => ({ ok: false, error: { error } }) as const;

describe("refusals", () => {
  test("a forbidden write names its rule only when the viewer is still an admin", () => {
    expect(afterForbidden("admin")).toBe("rule");
    expect(afterForbidden("refused")).toBe("not-found");
    // A recheck that failed says nothing about the change, so no rule is claimed.
    expect(afterForbidden("unavailable")).toBe("unavailable");
  });

  test("a refused credential read is no page, so no token or list is shown to a demoted viewer", () => {
    expect(readRefusal(refused("forbidden"))).toBe("not-found");
    expect(readRefusal(refused("insufficient_scope"))).toBe("not-found");
    expect(readRefusal(refused("not-found"))).toBe("not-found");
    expect(readRefusal(refused("unauthenticated"))).toBe("signed-out");
    expect(readRefusal(refused("unavailable"))).toBeUndefined();
    expect(readRefusal("unavailable")).toBeUndefined();
    expect(readRefusal({ ok: true })).toBeUndefined();
  });
});

const request = (method: string, path: string, headers: Record<string, string>, env: unknown) =>
  peoplePages.request(`${origin}${path}`, { method, headers }, env as Env);
const neverAsked = {} as Env;

/** Every answer under /people is uncached and unframed, a refusal's raw text included. */
const expectShielded = (response: Response) => {
  expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  expect(response.headers.get("Content-Security-Policy")).toBe("frame-ancestors 'none'");
  expect(response.headers.get("X-Frame-Options")).toBe("DENY");
};

describe("requests no directory answers", () => {
  const samPage = `/people/${sam}`;
  // Representative routes: the list, a person, a confirmation, and a create, an issue and a role write.
  const routes = [
    ["GET", "/people"],
    ["GET", samPage],
    ["GET", `${samPage}/disable`],
    ["POST", "/people"],
    ["POST", `${samPage}/tokens`],
    ["POST", `${samPage}/role`],
    ["GET", "/people/admission/open"],
    ["POST", "/people/admission"],
    ["POST", "/people/admission/mode"],
  ] as const;

  test.each(routes)("%s %s with a bearer token is 403, before any lookup", async (method, path) => {
    const answer = await request(
      method,
      path,
      { Authorization: `Bearer pat_${"a".repeat(43)}` },
      neverAsked,
    );
    expect(answer.status).toBe(403);
    expect(await answer.text()).toBe("People require a signed-in browser.");
    expectShielded(answer);
  });

  test.each(routes)("%s %s signed out asks for a sign-in", async (method, path) => {
    const answer = await request(method, `${path}?done=created`, {}, neverAsked);
    if (method === "GET") {
      expect(answer.status).toBe(303);
      expect(answer.headers.get("Location")).toBe(
        `/auth/sign-in?next=${encodeURIComponent(`${path}?done=created`)}`,
      );
    } else {
      expect(answer.status).toBe(401);
      expect(await answer.text()).toBe("Sign in to manage people.");
    }
    expectShielded(answer);
  });

  const logged = spyOn(console, "error").mockImplementation(() => {});
  afterAll(() => logged.mockRestore());

  test.each(routes)("%s %s whose session lookup throws is the 503 page", async (method, path) => {
    // The directory is the only binding a session lookup reaches; here it is down.
    const down = {
      DIRECTORY: {
        idFromName: () => ({}),
        get: () => ({
          actorForSession: async () => {
            throw new Error("the directory is away");
          },
        }),
      },
    };
    const cookie = { Cookie: `__Host-bricole_session=${"s".repeat(43)}`, Origin: origin };
    const answer = await request(method, path, cookie, down);
    expect(answer.status).toBe(503);
    const page = await answer.text();
    expect(page).toContain("This page couldn’t be loaded");
    // Who asked is unknown, so the page names no one and offers no way into the library.
    expect(page).not.toContain("View your artifacts");
    expectShielded(answer);
    expect(logged).toHaveBeenCalledWith("people page: session unavailable", {
      reason: "directory",
    });
    // A bearer token is still refused before the lookup it would need.
    const bearer = await request(method, path, { Authorization: "Bearer pat_x" }, down);
    expect(bearer.status).toBe(403);
  });
});

// A signed-in admin whose session and listing the directory answers; nothing else is asked.
const signedIn = (provider: string) => ({
  SIGN_IN_PROVIDER: provider,
  DIRECTORY: {
    idFromName: () => ({}),
    get: () => ({
      actorForSession: async () => ({
        id: ines,
        label: "Ines Moreau",
        canCreate: true,
        hostRole: "admin",
      }),
      listActors: async () => ({ ok: true, value: [admin] }),
    }),
  },
});

describe("admission routes on a host that does not sign in by email", () => {
  const cookie = {
    Cookie: `__Host-bricole_session=${"s".repeat(43)}`,
    Origin: origin,
    "Content-Type": "application/x-www-form-urlencoded",
  };

  test.each([
    ["access", "POST", "/people/admission"],
    ["access", "POST", "/people/admission/remove"],
    ["access", "POST", "/people/admission/mode"],
    ["access", "GET", "/people/admission/open"],
    ["oidc", "POST", "/people/admission"],
    ["oidc", "POST", "/people/admission/remove"],
    ["oidc", "POST", "/people/admission/mode"],
    ["oidc", "GET", "/people/admission/open"],
  ])("%s: %s %s is not found, a stale form included", async (provider, method, path) => {
    const answer = await peoplePages.request(
      `${origin}${path}`,
      { method, headers: cookie, ...(method === "POST" ? { body: "csrf=stale" } : {}) },
      signedIn(provider) as unknown as Env,
    );
    expect(answer.status).toBe(404);
    expect(answer.headers.get("Location")).toBeNull();
    expectShielded(answer);
  });

  test("the same admin on an email host is let through to the form check", async () => {
    // So the 404s above are the provider's, not a gate that refused this stub.
    const answer = await peoplePages.request(
      `${origin}/people/admission`,
      { method: "POST", headers: cookie, body: "csrf=stale" },
      signedIn("email") as unknown as Env,
    );
    expect(answer.status).toBe(303);
    expect(answer.headers.get("Location")).toBe("/people?error=expired&at=sign-in#sign-in");
  });
});
