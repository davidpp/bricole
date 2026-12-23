import { describe, expect, test } from "bun:test";
import { ArtifactId, ConnectionId, type ConnectionListing } from "@bricole/protocol";
import { isLoopbackHost, renderConnectionsPage, type ConnectionsPage } from "./connections";
import { renderDocument } from "./layout";

// Connected agents names each app by its client name, says what each connection may do in the
// consent page's words, and gives every connection a form the disconnect route accepts.
// Everything an app wrote about itself is escaped.

const assets = { scriptSrc: "/assets/library.js", styleHrefs: [] };
const origin = "https://pew.example.com";
const hostile = `"><script>alert(1)</script>`;
const claudeCode = "https://claude.ai/oauth/claude-code-client-metadata";
const rollout = ArtifactId.parse(`art_${"t".repeat(26)}`);
const gone = ArtifactId.parse(`art_${"g".repeat(26)}`);

function connection(suffix: string, fields: Partial<ConnectionListing> = {}): ConnectionListing {
  return {
    id: ConnectionId.parse(`con_${suffix.repeat(26)}`),
    clientId: claudeCode,
    clientDomain: "claude.ai",
    clientName: "Claude Code",
    redirectHost: "localhost",
    scopes: ["bricole:read", "bricole:write", "bricole:share"],
    resource: `${origin}/mcp`,
    createdAt: "2026-11-20T09:00:00.000Z",
    lastUsedAt: "2026-11-24T16:30:00.000Z",
    revokedAt: null,
    revokedBy: null,
    ...fields,
  };
}

const page = (fields: Partial<ConnectionsPage>): string =>
  renderConnectionsPage({
    actorLabel: "Sam Rivera",
    assets,
    origin,
    csrf: "csrf-token",
    connections: [],
    titles: new Map(),
    idle: "30 days",
    ...fields,
  });

test("connections group by client ID, in the order each client first connected", () => {
  const html = page({
    connections: [
      connection("a"),
      connection("b", {
        clientId: "https://tools.example.com/client.json",
        clientDomain: "tools.example.com",
        clientName: "Helper",
        redirectHost: "tools.example.com",
      }),
      connection("c", { resource: `${origin}/a/${rollout}/mcp` }),
    ],
    titles: new Map([[rollout, "Rollout plan"]]),
  });
  expect(html).toContain(assets.scriptSrc);
  expect(html).toContain('id="host-filter-input"');
  const headings = [...html.matchAll(/<h2>(.*?)<\/h2>/g)].map((match) => match[1]);
  expect(headings).toEqual([
    "Claude Code",
    'An app from tools.example.com <span class="agent-says">that calls itself “Helper”</span>',
  ]);
  const claude = html.slice(html.indexOf("<h2>Claude Code"), html.indexOf("<h2>An app"));
  expect(claude).toContain("Acts as you on <strong>pew.example.com</strong>");
  expect(claude).toContain("Uses the tools of <strong>Rollout plan</strong>");
});

test("the host's own CLI client is named Bricole CLI and its /api sign-in acts on this host", () => {
  const cli = "cli0client0id0x";
  const html = page({
    connections: [
      connection("a", {
        clientId: cli,
        clientDomain: null,
        clientName: "Bricole CLI",
        redirectHost: "127.0.0.1",
        resource: `${origin}/api`,
      }),
    ],
    cliClient: cli,
  });
  expect([...html.matchAll(/<h2>(.*?)<\/h2>/g)].map((match) => match[1])).toEqual(["Bricole CLI"]);
  expect(html).toContain(`<p class="agent-where">On this computer</p>`);
  expect(html).toContain("Acts as you on <strong>pew.example.com</strong>");
  expect(html).not.toContain(`${origin}/api`);
});

test("a mapped client is named by its product, any other by its domain and what it calls itself", () => {
  const html = page({
    connections: [
      connection("a"),
      connection("b", {
        clientId: "https://claude.ai.example.net/meta",
        clientDomain: "claude.ai.example.net",
        clientName: "Claude Code",
      }),
      // A client with no domain cannot connect today (DCR is off); its ID is still the most honest name.
      connection("c", { clientId: "client-7", clientDomain: null, clientName: "Seven" }),
    ],
  });
  expect(html).toContain("<h2>Claude Code</h2>");
  expect(html).toContain(
    '<h2>An app from claude.ai.example.net <span class="agent-says">that calls itself “Claude Code”</span></h2>',
  );
  expect(html).toContain(
    '<h2>An app from client-7 <span class="agent-says">that calls itself “Seven”</span></h2>',
  );
});

test("a group whose redirects are all loopback is on this computer; a mixed one says so per row", () => {
  const local = page({
    connections: [connection("a"), connection("b", { redirectHost: "127.0.0.1" })],
  });
  expect(local).toContain('<p class="agent-where">On this computer</p>');
  expect(local.match(/On this computer/g)).toHaveLength(1);

  const remote = page({ connections: [connection("a", { redirectHost: "agent.example.com" })] });
  expect(remote).not.toContain("On this computer");

  const mixed = page({
    connections: [
      connection("a", { redirectHost: "agent.example.com" }),
      connection("b", { redirectHost: "[::1]" }),
    ],
  });
  expect(mixed).not.toContain('class="agent-where"');
  const rows = mixed.split('<li class="connection">').slice(1);
  expect(rows[0]).not.toContain("On this computer");
  expect(rows[1]).toContain("<span>On this computer</span>");
});

test("loopback is localhost, ::1 and 127.0.0.0/8, as the consent page decides it", () => {
  for (const host of ["localhost", "LOCALHOST", "::1", "[::1]", "127.0.0.1", "127.255.0.9"])
    expect(isLoopbackHost(host)).toBe(true);
  for (const host of ["127.0.0.1.example.com", "127.0.0.256", "128.0.0.1", "localhost.example", ""])
    expect(isLoopbackHost(host)).toBe(false);
});

test("each connection says what it may do in the consent page's words", () => {
  const html = page({
    connections: [
      connection("a", { scopes: ["bricole:read"] }),
      connection("b", {
        resource: `${origin}/a/${rollout}/mcp`,
        scopes: ["bricole:read", "bricole:write"],
      }),
      connection("c", { resource: `${origin}/a/${gone}/mcp`, scopes: ["bricole:share"] }),
      connection("d", { scopes: [] }),
    ],
    titles: new Map([
      [rollout, "Rollout plan"],
      [gone, null],
    ]),
  });
  const rows = html.split('<li class="connection">').slice(1);
  expect(rows[0]).toContain("<li>Read the artifacts you can open</li>");
  expect(rows[0]).not.toContain("Comment, publish");
  expect(rows[1]).toContain(
    "<li>Use the tools that read Rollout plan</li><li>Use the tools that change Rollout plan</li>",
  );
  // No role left there: the artifact is not named, but the connection can still be cut off.
  expect(rows[2]).toContain("Uses the tools of an artifact you can no longer open");
  expect(rows[2]).toContain("<li>Use the tools that share it</li>");
  expect(rows[2]).toContain('name="connection" value="con_cccccccccccccccccccccccccc"');
  expect(rows[3]).toContain("It may do nothing here");
});

test("a resource this host does not serve is shown as recorded, with its scopes' own names", () => {
  const html = page({
    connections: [
      connection("a", {
        resource: "https://old.example.com/a/art_x/mcp",
        scopes: ["bricole:read", "bricole:write"],
      }),
    ],
  });
  expect(html).toContain("Reaches <code>https://old.example.com/a/art_x/mcp</code>");
  expect(html).toContain(
    '<ul class="check-list connection-abilities"><li><code>bricole:read</code></li><li><code>bricole:write</code></li></ul>',
  );
  // Not the host's words: those would describe an artifact-scoped write as host-wide.
  expect(html).not.toContain("Comment, publish and create artifacts as you");
});

test("an artifact whose name did not load shows its address, never that the person lost it", () => {
  const html = page({
    connections: [
      connection("a", { resource: `${origin}/a/${rollout}/mcp`, scopes: ["bricole:read"] }),
      connection("b", { resource: `${origin}/a/${gone}/mcp` }),
    ],
    titles: new Map([[gone, "Field trip checklist"]]),
  });
  const rows = html.split('<li class="connection">').slice(1);
  expect(rows[0]).toContain(`Uses the tools of the artifact at <code>/a/${rollout}</code>`);
  expect(rows[0]).toContain("<li>Use the tools that read it</li>");
  expect(rows[0]).toContain('name="connection" value="con_aaaaaaaaaaaaaaaaaaaaaaaaaa"');
  expect(rows[0]).toContain(
    `Disconnect<span class="visually-hidden"> Claude Code from the artifact at /a/${rollout}, connected`,
  );
  expect(rows[1]).toContain("Uses the tools of <strong>Field trip checklist</strong>");
  expect(html).not.toContain("can no longer open");
  expect(html).toContain("Some artifacts appear by their address because their names didn’t load.");
  expect(html).toContain("Disconnect all</button>");
});

test("with every name loaded, the page does not mention unloaded names", () => {
  const html = page({
    connections: [connection("a", { resource: `${origin}/a/${rollout}/mcp` })],
    titles: new Map([[rollout, "Rollout plan"]]),
  });
  expect(html).not.toContain("didn’t load");
});

test("connected-on and last-used dates are UTC days; a connection never used says so", () => {
  const used = page({ connections: [connection("a")] });
  expect(used).toContain('<time datetime="2026-11-20T09:00:00.000Z">Connected Nov 20, 2026</time>');
  expect(used).toContain('<time datetime="2026-11-24T16:30:00.000Z">Last used Nov 24, 2026</time>');
  const unused = page({ connections: [connection("a", { lastUsedAt: null })] });
  expect(unused).toContain("<span>Not used yet</span>");
  expect(unused).not.toContain("Last used");
});

test("each Disconnect posts its connection with the CSRF token, and Disconnect all posts none", () => {
  const html = page({
    connections: [connection("a"), connection("b", { resource: `${origin}/a/${rollout}/mcp` })],
    titles: new Map([[rollout, "Rollout plan"]]),
  });
  const forms = [
    ...html.slice(html.indexOf("<main")).matchAll(/<form[^>]*>([\s\S]*?)<\/form>/g),
  ].map((match) => match[0]);
  expect(forms).toHaveLength(3);
  for (const form of forms) {
    expect(form).toContain('method="post" action="/connections/disconnect"');
    expect(form).toContain('<input type="hidden" name="csrf" value="csrf-token">');
  }
  expect(forms[2]).not.toContain('name="connection"');
  expect(forms[2]).toContain(">Disconnect all</button>");
  expect(forms[0]).toContain('name="connection" value="con_aaaaaaaaaaaaaaaaaaaaaaaaaa"');
  expect(forms[1]).toContain('name="connection" value="con_bbbbbbbbbbbbbbbbbbbbbbbbbb"');
  // Each button's accessible name tells the rows apart: the app, what it reaches and since when.
  // Two connections of one app to one resource on the same day still read alike; nothing listed
  // tells them apart.
  expect(forms[0]).toContain(
    'Disconnect<span class="visually-hidden"> Claude Code from pew.example.com, connected Nov 20, 2026</span>',
  );
  expect(forms[1]).toContain(
    'Disconnect<span class="visually-hidden"> Claude Code from Rollout plan, connected Nov 20, 2026</span>',
  );
});

test("with nothing connected, the page says so and where an agent connects, with no disconnect forms", () => {
  const html = page({});
  expect(html).not.toContain(assets.scriptSrc);
  expect(html).not.toContain('id="host-filter-input"');
  expect(html).toContain("No agents are connected.");
  expect(html).toContain("choose <strong>MCP</strong> in the bar");
  expect(html.slice(html.indexOf("<main"))).not.toContain("<form");
});

test("nothing an app or an artifact wrote reaches the page as markup", () => {
  const html = page({
    actorLabel: `Sam${hostile}`,
    connections: [
      connection("a", {
        clientId: `https://evil.example/${hostile}`,
        clientDomain: `evil.example${hostile}`,
        clientName: `Claude Code${hostile}`,
        redirectHost: `cb.example${hostile}`,
        resource: `${origin}/a/${rollout}/mcp`,
      }),
      connection("b", { resource: `https://elsewhere.example/${hostile}` }),
    ],
    titles: new Map([[rollout, `Rollout plan${hostile}`]]),
  });
  expect(html).not.toContain("<script>");
  expect(html).toContain("&lt;script&gt;");
  // A quote an app wrote stays inside the attribute it was put in.
  expect(html).toContain(
    '<section class="agent" aria-label="An app from evil.example&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;">',
  );
});

test("the connected agents page reaches Settings from the person's face", () => {
  const html = page({});
  expect(html).toContain('popovertarget="account-menu"');
  expect(html).toContain('<a class="menu-item" href="/settings">');
  expect(html).not.toContain('href="/connections"');
});

/** The bar's markup with every place a label may sit out of sight taken out. */
const visibleBar = (html: string): string =>
  (html.match(/<header class="host-bar">[\s\S]*?<\/header>/)?.[0] ?? "")
    .replace(/ title="[^"]*"/g, "")
    .replace(/<span class="visually-hidden">[^<]*<\/span>/g, "")
    .replace(/<div class="bar-menu"[\s\S]*?<\/div>/g, "");

describe("the signed-in person in the bar", () => {
  const email = "sam.rivera@example.test";

  test("is a face that opens the account menu, the label only in its name, tooltip and menu", () => {
    const html = renderDocument({ title: "Home", actorLabel: email, main: "" });
    expect(html).toContain(
      `<button class="actor" type="button" popovertarget="account-menu" aria-controls="account-menu" title="${email}"><span class="actor-initial" aria-hidden="true">S</span><span class="visually-hidden">Signed in as ${email}, account menu</span></button>`,
    );
    expect(html).toContain(
      `<div class="bar-menu" id="account-menu" popover role="group" aria-label="Account"><p class="menu-head" title="${email}">${email}</p><ul class="menu-list"><li><a class="menu-item" href="/settings">`,
    );
    // Without the Popover API the face is a plain link to Settings instead.
    expect(html).toContain(
      `<a class="actor actor-link" href="/settings" title="${email}"><span class="actor-initial" aria-hidden="true">S</span><span class="visually-hidden">Signed in as ${email}. Settings</span></a>`,
    );
    expect(visibleBar(html)).not.toContain(email);
    expect(visibleBar(html)).toContain('class="actor-initial"');
  });

  for (const admin of [true, false]) {
    test(`Sign out comes last, after Settings and any Admin link (admin: ${admin})`, () => {
      const html = renderDocument({ title: "Settings", actorLabel: email, admin, main: "" });
      const menu = html.split('id="account-menu"')[1]?.split("</ul>")[0] ?? "";
      expect(menu.includes('href="/usage"')).toBe(admin);
      expect(menu).toContain('href="/settings"');
      expect(menu).toContain(
        '<form method="post" action="/auth/sign-out" data-agent-hidden><button class="menu-item" type="submit">',
      );
      expect(menu.endsWith("<span>Sign out</span></button></form></li>")).toBe(true);
    });
  }

  test("is absent signed out", () => {
    const html = renderDocument({ title: "Signed out", main: "" });
    expect(html).not.toContain("/settings");
    expect(html).not.toContain("/auth/sign-out");
    expect(html).not.toContain('class="actor"');
  });
});
