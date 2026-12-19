import { ActorId, ArtifactId, type Action, type Member, type ToolEntry } from "@bricole/protocol";
import { describe, expect, test } from "bun:test";
import { artifactResource } from "../oauth/resources";
import { renderArtifactPage, serverName, shellHeaders, type ArtifactPage } from "./artifact";

const id = ArtifactId.parse(`art_${"q".repeat(26)}`);
const sam = ActorId.parse(`act_${"a".repeat(26)}`);
const avery = ActorId.parse(`act_${"b".repeat(26)}`);
const people: Member[] = [
  { id: sam, label: "Sam Rivera", kind: "person", role: "owner" },
  { id: avery, label: "Avery <Bot>", kind: "agent", role: "contributor" },
];

const page = (actions: readonly Action[], extra: Partial<ArtifactPage> = {}): string =>
  renderArtifactPage({
    id,
    path: "/",
    artifactUrl: `https://host.example/a/${id}`,
    title: "Week of Nov 23 & more",
    revision: 4,
    actor: { id: sam, label: "Sam Rivera" },
    actions: new Set(actions),
    people,
    appOrigin: `http://art-${"q".repeat(26)}.localhost:8795`,
    csrfToken: "csrf-token-value",
    assets: { scriptSrc: "/assets/shell-x.js", styleHrefs: ["/assets/shell-x.css"] },
    mcp: undefined,
    ...extra,
  });

/** The labels of the More menu's items, in order. */
const moreItems = (html: string): string[] => {
  const menu = html.slice(html.indexOf('id="more-actions"'));
  return [
    ...menu.slice(0, menu.indexOf("</div>")).matchAll(/<span>([^<]+)<\/span><\/(?:a|button)>/g),
  ].map((match) => match[1] ?? "");
};

describe("renderArtifactPage", () => {
  test("frames the host's entry page and names the only origin the port may go to", () => {
    const html = page(["artifact.read", "people.list", "comments.read", "comments.write"]);
    expect(html).toContain(
      `<iframe class="app-frame" src="/a/${id}/entry" data-artifact="${id}" title="Week of Nov 23 &amp; more" data-app-origin="http://art-${"q".repeat(26)}.localhost:8795" allow="clipboard-write http://art-${"q".repeat(26)}.localhost:8795"></iframe>`,
    );
    expect(html).toContain('title="Week of Nov 23 &amp; more">Week of Nov 23 &amp; more</h1>');
    expect(html).toContain('<meta name="bricole-csrf" content="csrf-token-value">');
    expect(html).toContain('<script type="module" src="/assets/shell-x.js"></script>');
    expect(html).toContain('data-actions="artifact.read people.list comments.read comments.write"');
    expect(html).toContain('id="comments-mount"');
    expect(html).toContain('<span class="comments-count" hidden></span>');
    // The comments float over the frame's edge, opened from the bar.
    expect(html).toContain('popovertarget="comments"');
    expect(html).toContain('id="comments" popover="manual"');
  });

  test("names the base revision an instance served on the panel, and none for its own app", () => {
    const reads: Action[] = ["artifact.read", "comments.read"];
    expect(page(reads, { base: 8 })).toContain('data-revision="4" data-base="8" data-actor=');
    expect(page(reads)).toContain('data-revision="4" data-actor=');
  });

  test("hands the requested view to the entry page as a single query value", () => {
    expect(page(["artifact.read"])).toContain(`src="/a/${id}/entry"`);
    expect(page(["artifact.read"], { path: "/?view=open&revision=2" })).toContain(
      `src="/a/${id}/entry?path=%2F%3Fview%3Dopen%26revision%3D2"`,
    );
  });

  test("lists who has access, escaped, with the viewer and agents marked", () => {
    const html = page(["artifact.read", "people.list"]);
    expect(html).toContain('id="access" popover');
    expect(html).toContain(`<code id="access-url">https://host.example/a/${id}</code>`);
    expect(html).toContain('data-copy="access-url" data-copied="Copied the artifact link" hidden>');
    expect(html).toContain('Who has access <span class="card-count">2 people</span>');
    expect(html).toContain('Sam Rivera</span> <span class="person-you">(you)</span>');
    expect(html).toContain('Avery &lt;Bot&gt;</span> <span class="actor-kind">Agent</span>');
  });

  test("names the revision and who can open it in the bar, faces first", () => {
    const html = page(["artifact.read", "people.list"]);
    expect(html).toContain(
      '<span class="visually-hidden">History, revision </span><span class="bar-revision-number">r4</span>',
    );
    // A person is a disc and an agent a square, as the comments draw them; the count is spoken.
    expect(html).toContain(
      '<span class="faces" aria-hidden="true"><span class="face">S</span><span class="face face-agent">A</span></span>',
    );
    expect(html).toContain(
      '<span class="bar-label">Share</span><span class="visually-hidden">, 2 people have access</span>',
    );
    expect(html).toContain('popovertarget="access" aria-controls="access"');
  });

  test("puts who is here now before Share, apart from it, only when the page asks", () => {
    const actions: Action[] = ["artifact.read", "people.list"];
    expect(page(actions)).not.toContain('class="bar-button here-button"');
    const html = page(actions, { presence: true });
    const end = html.slice(html.indexOf('<div class="bar-end">'), html.indexOf("</header>"));
    expect(end.indexOf("here-button")).toBeLessThan(end.indexOf("share-button"));
    // Its own button outside Share's, hidden until the shell reads who is here, opening their names.
    expect(end).toContain(
      `<button class="bar-button here-button" type="button" popovertarget="here-list" aria-controls="here-list" data-viewer="${sam}" hidden><span class="faces here-faces" aria-hidden="true"></span>`,
    );
    expect(end).toContain('id="here-list" popover role="group" aria-label="Here now"');
    expect(end).toContain('<span class="visually-hidden here-said" role="status"></span>');
    expect(end.slice(end.indexOf("share-button"))).not.toContain("here-faces");
  });

  test("leads the bar's end with Share and Comments, then More, then the person's face", () => {
    const html = page(["artifact.read", "people.list", "comments.read"]);
    const end = html.slice(html.indexOf('<div class="bar-end">'), html.indexOf("</header>"));
    const order = ["share-button", "comments-button", "more-button", 'class="actor"'].map((mark) =>
      end.indexOf(mark),
    );
    expect(order.every((at) => at >= 0)).toBe(true);
    expect(order).toEqual(order.toSorted((a, b) => a - b));
    // The person is a face: their label is out of sight, in the face's name, tooltip and menu.
    const seen = end
      .replace(/ title="[^"]*"/g, "")
      .replace(/<span class="visually-hidden">[^<]*<\/span>/g, "")
      .replace(/<div class="bar-menu"[\s\S]*?<\/div>/g, "");
    expect(seen).not.toContain("Sam Rivera");
    expect(end).toContain('<p class="menu-head" title="Sam Rivera">Sam Rivera</p>');
    // Comments is an icon with its count; its word is only in its name and tooltip.
    expect(html).toContain(
      '<button class="bar-button comments-button" type="button" popovertarget="comments" aria-controls="comments" title="Comments">',
    );
    expect(html).toContain(
      '<span class="visually-hidden">Comments</span><span class="comments-count" hidden></span></button>',
    );
    // The shell hands focus back to the first comments invoker in the page: the bar's.
    const first = html.indexOf('popovertarget="comments"');
    expect(html.lastIndexOf("<button", first)).toBe(
      html.indexOf('<button class="bar-button comments-button"'),
    );
    expect(html).toContain(
      '<button class="bar-button more-button" type="button" popovertarget="more-actions" aria-controls="more-actions" title="More actions">',
    );
  });

  test("puts only what the viewer can reach behind More, in a fixed order", () => {
    expect(moreItems(page(["artifact.read"]))).toEqual(["Search", "App releases", "Activity"]);
    const tools = page(["artifact.read", "data.write"], {
      mcp: { server, tools: [addEntry], revision: 4 },
    });
    expect(moreItems(tools)).toEqual(["Search", "App releases", "Activity", "Connect an agent"]);
    const classified = page(["artifact.read", "properties.write"], {
      mcp: { server, tools: [addEntry], revision: 4 },
      properties: {
        vocabulary: { definitions: [], valuesInUse: {} },
        values: {},
        canWrite: true,
        canManage: false,
      },
    });
    expect(moreItems(classified)).toEqual([
      "Search",
      "App releases",
      "Activity",
      "Connect an agent",
      "Properties",
    ]);
    expect(classified).toContain(
      '<button class="menu-item" type="button" popovertarget="properties" aria-controls="properties">',
    );
    expect(classified).toContain(`<a class="menu-item" href="/a/${id}/activity">`);
    expect(classified).toContain(
      '<button class="menu-item" type="button" popovertarget="history" aria-controls="history">',
    );
  });

  test("keeps the revision chip at the start and Connect and Properties only behind More", () => {
    const html = page(["artifact.read", "data.write", "properties.write"], {
      mcp: { server, tools: [addEntry], revision: 4 },
      properties: {
        vocabulary: { definitions: [], valuesInUse: {} },
        values: {},
        canWrite: true,
        canManage: false,
      },
    });
    const menu = html.slice(html.indexOf('id="more-actions"'));
    const inMenu = (at: number) =>
      at > html.indexOf('id="more-actions"') &&
      at < html.indexOf('id="more-actions"') + menu.indexOf("</div>");
    for (const card of ["properties", "connect"]) {
      const triggers = [
        ...html.matchAll(new RegExp(`popovertarget="${card}"(?! popovertargetaction)`, "g")),
      ];
      expect(triggers).toHaveLength(1);
      expect(inMenu(triggers[0]?.index ?? -1)).toBe(true);
    }
    const bar = html.slice(
      html.indexOf('<header class="host-bar">'),
      html.indexOf('<div class="bar-end">'),
    );
    expect(bar).toContain('class="bar-revision history-button"');
    expect(html).not.toContain("properties-button");
    expect(html).not.toContain('<span class="bar-label">Connect');
    // Without the Popover API the bar keeps Search as a plain link, which CSS hides otherwise.
    expect(html).toContain('<a class="bar-button bar-search" href="/search" title="Search">');
  });

  test("shows a Viewer without comments.read neither the panel's comments nor the count", () => {
    const html = page(["artifact.read", "people.list"]);
    expect(html).not.toContain('id="comments"');
    expect(html).not.toContain('class="comments-count"');
  });

  test("renders without the shell's script and without the people list", () => {
    const html = page(["artifact.read"], { assets: undefined, people: undefined });
    expect(html).not.toContain("<script");
    expect(html).not.toContain('id="access"');
    expect(html).toContain("<iframe");
  });
});

const server = artifactResource("https://host.example", id);
const addEntry: ToolEntry = {
  name: "add_entry",
  title: "Add an entry",
  description: `Adds one entry. <script>alert("x")</script> & it's "quoted".`,
  inputSchema: {
    type: "object",
    properties: {
      label: { type: "string", description: "What the entry says, <b>plain</b>." },
      tags: { type: "array", items: { type: "string" } },
      state: { type: ["string", "null"], enum: ["open", "done"] },
    },
    required: ["label"],
  },
  outputSchema: { type: "object", properties: { saved: { type: "boolean" } } },
  action: "data.write",
};
// An author may publish a schema that no reader of properties expects.
const oddEntry: ToolEntry = {
  name: "odd_entry",
  description: "Takes whatever it takes.",
  inputSchema: { type: "object", properties: "none", required: "label" },
  action: "artifact.read",
};

const withTools = (tools: readonly ToolEntry[], revision = 4) =>
  page(["artifact.read", "data.write"], { mcp: { server, tools, revision } });

describe("the agent card", () => {
  test("opens from the bar and names the server once, as the OAuth resource spells it", () => {
    const html = withTools([addEntry]);
    expect(html).toContain('popovertarget="connect" aria-controls="connect"');
    expect(html).toContain('id="connect" popover aria-labelledby="connect-title"');
    expect(server).toBe(`https://host.example/a/${id}/mcp`);
    // The URL to paste stands alone once; the commands carry it inside them.
    expect(html.split(`>${server}</code>`)).toHaveLength(2);
    expect(html).toContain(
      `<div class="copyable anchor" role="group" aria-labelledby="connect-url-label"><code id="connect-url">${server}</code>`,
    );
    expect(html).toContain('<p class="field-label" id="connect-url-label">Server URL</p>');
    expect(html.indexOf('id="connect-url"')).toBeLessThan(html.indexOf('class="client-pick"'));
    expect(html).toContain(
      `claude mcp add --transport http week-of-nov-23-more-qqqqqq ${server}</code>`,
    );
    expect(html).toContain(`codex mcp add week-of-nov-23-more-qqqqqq --url ${server}</code>`);
    // Copy buttons wait for the shell's script; the text alone works without it.
    expect(html).toContain('data-copy="connect-url" data-copied="Copied the server URL" hidden>');
    expect(html).toContain(
      'data-copy="connect-claude" data-copied="Copied the Claude Code command" hidden>',
    );
    expect(html).toContain("Listed from r4, the revision in the bar.");
  });

  test("picks one agent at a time with radios the page's CSS answers, Claude Code first", () => {
    const html = withTools([addEntry]);
    expect(html).toContain('<legend class="field-label">Add it to</legend>');
    expect(html).toContain(
      '<input class="visually-hidden" type="radio" name="connect-client" id="client-claude" value="claude" checked data-remember><label for="client-claude">Claude Code</label>',
    );
    for (const [client, label] of [
      ["codex", "Codex"],
      ["chatgpt", "ChatGPT"],
      ["other", "Other"],
    ]) {
      expect(html).toContain(
        `id="client-${client}" value="${client}" data-remember><label for="client-${client}">${label}</label>`,
      );
      // Every way in is in the page, so none needs script to reach.
      expect(html).toContain(`<div class="client" data-client="${client}">`);
      expect(html).toContain(
        `.connect:has(#client-${client}:not(:checked)) [data-client="${client}"]`,
      );
    }
    expect(html.match(/ checked data-remember/g)).toHaveLength(1);
  });

  test("tells Codex users that adding the server starts sign-in, and how to finish it", () => {
    expect(withTools([addEntry])).toContain(
      "Codex starts sign-in as it adds the server. If sign-in doesn't finish, run <code>codex mcp login week-of-nov-23-more-qqqqqq</code>.",
    );
  });

  test("gives ChatGPT what it needs first, then its steps against the one URL", () => {
    const html = withTools([addEntry]);
    const chatgpt = html.slice(
      html.indexOf('<div class="client" data-client="chatgpt">'),
      html.indexOf('<div class="client" data-client="other">'),
    );
    expect(chatgpt).not.toContain(server);
    expect(chatgpt).toContain("Needs a ChatGPT plan with custom MCP servers");
    expect(chatgpt).toContain(
      '<a class="external" href="https://help.openai.com/en/articles/12584461" target="_blank" rel="noopener noreferrer">',
    );
    expect(chatgpt).toContain(
      "For these steps, paste a public HTTPS URL that ChatGPT can reach directly.",
    );
    expect(chatgpt.indexOf("public HTTPS")).toBeLessThan(
      chatgpt.indexOf('<ol class="client-steps">'),
    );
    expect(chatgpt).toContain("<b>Plugins</b>, then <b>+</b> and <b>Add custom MCP server</b>");
    // The name it suggests is the title, escaped, as ChatGPT will show it.
    expect(chatgpt).toContain(
      'Name it <b class="step-title">Week of Nov 23 &amp; more</b>, paste the server URL and choose <b>OAuth</b> with <b>CIMD</b>.',
    );
    expect(chatgpt).toContain("Acknowledge the warning, then choose <b>Create as a plugin</b>.");
    expect(chatgpt).toContain("Install it and select it with <b>@</b> in a new chat.");
  });

  test("lists each tool as a row that opens, escaping all the author wrote", () => {
    const html = withTools([addEntry]);
    expect(html).toContain('Tools you can call <span class="card-count">1</span>');
    expect(html).toContain('<li><details class="tool">');
    expect(html).toContain(
      '<code class="tool-name">add_<wbr>entry</code><span class="tool-action"><span class="visually-hidden">Needs </span>data.write</span>',
    );
    // The title is the row's line; the description waits inside it.
    expect(html).toContain('<span class="tool-line">Add an entry</span></summary>');
    expect(html).toContain(
      '<p class="tool-description">Adds one entry. &lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; it&#39;s &quot;quoted&quot;.</p>',
    );
    expect(html).not.toContain("<script>alert");
    expect(html).toContain(
      '<dt><code>label</code> <span class="param-type">string</span> <span class="param-required">required</span></dt><dd>What the entry says, &lt;b&gt;plain&lt;/b&gt;.</dd>',
    );
    expect(html).toContain('<code>tags</code> <span class="param-type">string[]</span></dt>');
    expect(html).toContain(
      '<span class="param-type">string | null</span></dt><dd>One of <code>&quot;open&quot;</code>, <code>&quot;done&quot;</code>.</dd>',
    );
    expect(html).not.toContain('class="tool-params-none"');
    expect(html).toContain('<p class="schema-label">Output</p>');
    expect(html).toContain("&quot;saved&quot;: {");
  });

  test("gives a tool without a title its description as the row's line, said once", () => {
    const html = withTools([oddEntry]);
    expect(html).toContain('<span class="tool-line">Takes whatever it takes.</span></summary>');
    expect(html.split("Takes whatever it takes.")).toHaveLength(2);
    expect(html).not.toContain('class="tool-description"');
    expect(html).not.toContain('<p class="schema-label">Output</p>');
  });

  test("says No parameters only when the schema provably takes none, and points to it otherwise", () => {
    const said = (inputSchema: ToolEntry["inputSchema"]) =>
      /<p class="tool-params-none">([^<]*)<\/p>/.exec(
        withTools([{ ...oddEntry, inputSchema }]),
      )?.[1];
    // An object that does not close itself takes any named input.
    expect(said({ type: "object" })).toBe("See the input schema.");
    expect(said({ type: "object", properties: {} })).toBe("See the input schema.");
    expect(said({ type: "object", additionalProperties: false })).toBe("No parameters.");
    expect(said({ type: "object", minProperties: 1 })).toBe("See the input schema.");
    expect(said({ type: "object", additionalProperties: false, minProperties: 1 })).toBe(
      "See the input schema.",
    );
    expect(said({ type: "object", properties: {}, additionalProperties: false })).toBe(
      "No parameters.",
    );
    // Properties that are not an object, and a required that is not a list.
    expect(said(oddEntry.inputSchema)).toBe("See the input schema.");
    for (const keyword of ["allOf", "anyOf", "oneOf"])
      expect(said({ type: "object", [keyword]: [{ properties: { a: {} } }] })).toBe(
        "See the input schema.",
      );
    expect(said({ type: "object", additionalProperties: true })).toBe("See the input schema.");
    expect(said({ type: "object", additionalProperties: { type: "string" } })).toBe(
      "See the input schema.",
    );
    expect(said({ type: "object", required: ["label"] })).toBe("See the input schema.");
    expect(said({ type: "object", properties: { label: { type: "string" } }, anyOf: [{}] })).toBe(
      "More inputs in the input schema.",
    );
    expect(
      said({
        type: "object",
        properties: { label: { type: "string" } },
        additionalProperties: false,
      }),
    ).toBeUndefined();
  });

  test("says when the tools come from a revision newer than the bar's", () => {
    expect(withTools([addEntry], 5)).toContain("Listed from r5, which was published after");
  });

  test("is absent when the head declares no tools, or none this viewer may call", () => {
    for (const html of [page(["artifact.read"]), withTools([])]) {
      expect(html).not.toContain('popovertarget="connect" aria-controls');
      expect(html).not.toContain('id="connect"');
      expect(html).not.toContain('name="connect-client"');
    }
  });
});

describe("serverName", () => {
  const other = ArtifactId.parse(`art_${"b".repeat(26)}`);

  test("keeps the title's words in a-z, 0-9 and hyphens, never leading with a hyphen", () => {
    expect(serverName("Week of Nov 23 & more", id)).toBe("week-of-nov-23-more-qqqqqq");
    expect(serverName("  --Résumé: Café!  ", id)).toBe("resume-cafe-qqqqqq");
    expect(serverName("A very long title that keeps going well past the cap", id)).toBe(
      "a-very-long-title-that-k-qqqqqq",
    );
  });

  test("tells apart two artifacts with the same title", () => {
    expect(serverName("Weekly plan", id)).not.toBe(serverName("Weekly plan", other));
    expect(serverName("Weekly plan", other)).toBe("weekly-plan-bbbbbb");
  });

  test("stands art in for a title that leaves nothing", () => {
    expect(serverName("日本語", id)).toBe("art-qqqqqq");
  });
});

describe("shellHeaders", () => {
  test("refuse every framer, so no sibling artifact origin can clickjack the panel", () => {
    expect(shellHeaders["Content-Security-Policy"]).toBe("frame-ancestors 'none'");
  });
});
