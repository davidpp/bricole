import { ArtifactId, ActorId, Revision, type ListedArtifact } from "@bricole/protocol";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { homeSort, listingUrl, renderHomePage } from "./home";

const assets = { scriptSrc: "/assets/library.js", styleHrefs: [] };
const row = (title: string, role: ListedArtifact["role"], owner: string): ListedArtifact => ({
  id: ArtifactId.parse("art_abcdefghijklmnopqrstuvwxyz"),
  title,
  revision: Revision.parse(3),
  role,
  owners: [{ id: ActorId.parse(`act_${"a".repeat(26)}`), label: owner }],
  since: "2026-11-20T12:00:00.000Z",
  updated: "2026-11-27T09:30:00.000Z",
  properties: {},
});

const previewed = (src: string): ListedArtifact => ({
  ...row("Field trip", "owner", "Sam Rivera"),
  preview: src,
});

// Three previewed cards numbered from `from`, for counting the eager first row across sections.
const listed = (from: number) => ({
  list: {
    artifacts: [from, from + 1, from + 2].map((n) => previewed(`/p?v=${n}`)),
    nextCursor: null,
  },
});

describe("renderHomePage", () => {
  test("lists yours first, then shared rows by owner, role and revision", () => {
    const html = renderHomePage({
      actorLabel: "Sam Rivera",
      assets,
      owned: { list: { artifacts: [row("Field trip", "owner", "Sam Rivera")], nextCursor: null } },
      shared: {
        list: { artifacts: [row("Lunch <menu>", "contributor", "Avery & co")], nextCursor: null },
      },
    });
    expect(html).toContain(assets.scriptSrc);
    expect(html).toContain('class="artifacts cards"');
    expect(html).toContain('href="/?view=list">');
    expect(html).toContain("<span>List</span></a>");
    expect(html).toContain('id="host-filter-input"');
    expect(html.indexOf('id="yours"')).toBeLessThan(html.indexOf('id="shared"'));
    expect(html).toContain(
      '<a class="row-link" href="/a/art_abcdefghijklmnopqrstuvwxyz">Field trip</a>',
    );
    expect(html).toContain("Lunch &lt;menu&gt;");
    expect(html.split('id="shared"')[1]).not.toContain("/delete");
    expect(html).toContain('<span class="visually-hidden">Owned by </span>Avery &amp; co</span>');
    // On a card the role is plain text, not a chip, so it never reads as a tag.
    expect(html).toContain(
      '<span class="visually-hidden">Your access: </span>Contributor<span class="card-dot" aria-hidden="true">·</span>',
    );
    expect(html).toContain(
      '<time class="since" datetime="2026-11-27T09:30:00.000Z"><span class="visually-hidden">Updated </span>Nov 27, 2026</time>',
    );
    expect(html).not.toContain("Nov 20, 2026");
    // The home does not link to itself.
    expect(html).not.toContain('<a class="home"');
    // A shared card leaves its revision to the List view, where the role is a chip.
    const shared = html.split('id="shared"')[1]!;
    expect(shared).not.toContain('class="revision"');
    const list = renderHomePage({
      actorLabel: "Sam Rivera",
      assets,
      compact: true,
      shared: {
        list: { artifacts: [row("Lunch <menu>", "contributor", "Avery & co")], nextCursor: null },
      },
    });
    expect(list).toContain(
      '<span class="chip"><span class="visually-hidden">Your access: </span>Contributor</span>',
    );
    expect(list).toContain(
      '<span class="revision"><span class="visually-hidden">Revision </span><span aria-hidden="true">r</span>3</span>',
    );
  });

  test("leaves out yours when absent and explains an empty shared list", () => {
    const html = renderHomePage({
      actorLabel: "Blake",
      assets,
      shared: { list: { artifacts: [], nextCursor: null } },
    });
    expect(html).not.toContain(assets.scriptSrc);
    expect(html).not.toContain('id="host-filter-input"');
    expect(html).not.toContain('id="yours"');
    expect(html).toContain("Nothing has been shared with you yet.");
    expect(html).toContain('class="empty"');
    expect(html).not.toContain('class="pager"');
  });

  test("pages one section while keeping the other's cursor", () => {
    const html = renderHomePage({
      actorLabel: "Sam",
      compact: true,
      owned: { list: { artifacts: [], nextCursor: null }, cursor: "o2" },
      shared: {
        list: { artifacts: [row("A", "viewer", "Avery")], nextCursor: "s3" },
        cursor: "s2",
      },
    });
    expect(html).toContain("No more artifacts.");
    expect(html).toContain('href="/?shared=s2&amp;view=list#yours">First page</a>');
    expect(html).toContain('href="/?owned=o2&amp;view=list#shared">First page</a>');
    expect(html).toContain('href="/?owned=o2&amp;shared=s3&amp;view=list#shared">Next page</a>');
  });

  test("lists rows under each section's columns in the List view", () => {
    const html = renderHomePage({
      actorLabel: "Sam Rivera",
      assets,
      compact: true,
      owned: { list: { artifacts: [row("Field trip", "owner", "Sam Rivera")], nextCursor: null } },
      shared: { list: { artifacts: [row("Menu", "viewer", "Avery")], nextCursor: null } },
    });
    expect(html).toContain('<div class="list-card listing-owned">');
    expect(
      html.split(
        "<span>Artifact</span><span>Owner</span><span>Your access</span><span>Revision</span><span>Updated</span>",
      ),
    ).toHaveLength(3);
    expect(html).toContain(
      '<li class="list-row"><a class="row-link" href="/a/art_abcdefghijklmnopqrstuvwxyz">Menu</a>',
    );
    expect(html).toContain('<a href="/?view=list" aria-current="true">');
  });

  test("tells a creator with nothing yet how artifacts arrive", () => {
    const html = renderHomePage({
      actorLabel: "Riley",
      assets,
      owned: { list: { artifacts: [], nextCursor: null } },
      shared: { list: { artifacts: [], nextCursor: null } },
    });
    expect(html).toContain("No artifacts yet");
    expect(html).toContain("Connect an agent");
    expect(html).toContain("claude mcp add --transport http bricole https://&lt;this host&gt;/mcp");
    expect(html).not.toContain('id="yours"');
    expect(html).not.toContain('class="segmented view-switch"');
  });

  test("leads a card with its preview image, above its title", () => {
    const html = renderHomePage({
      actorLabel: "Sam Rivera",
      assets,
      owned: {
        list: {
          artifacts: [
            previewed('/api/artifacts/art_abcdefghijklmnopqrstuvwxyz/preview?v=d1&x="y"'),
          ],
          nextCursor: null,
        },
      },
      shared: { list: { artifacts: [], nextCursor: null } },
    });
    expect(html).toContain(
      '<li class="artifact-card"><div class="card-preview"><img src="/api/artifacts/art_abcdefghijklmnopqrstuvwxyz/preview?v=d1&amp;x=&quot;y&quot;" alt="" width="320" height="200" decoding="async"></div><div class="card-body">',
    );
  });

  test("loads the first row's five previews eagerly across sections, and lazily after", () => {
    const html = renderHomePage({
      actorLabel: "Sam Rivera",
      assets,
      owned: listed(1),
      shared: listed(4),
    });
    for (const n of [1, 2, 3, 4, 5])
      expect(html).toContain(`src="/p?v=${n}" alt="" width="320" height="200" decoding="async">`);
    for (const n of [6])
      expect(html).toContain(
        `src="/p?v=${n}" alt="" width="320" height="200" loading="lazy" decoding="async">`,
      );
    expect(html).not.toContain("fetchpriority");
  });

  test("keeps a card without a preview as it was, and the list view without images", () => {
    const cards = renderHomePage({
      actorLabel: "Sam Rivera",
      assets,
      csrf: "sample-session-csrf",
      sort: "created",
      owned: { list: { artifacts: [row("Field trip", "owner", "Sam Rivera")], nextCursor: null } },
      shared: { list: { artifacts: [], nextCursor: null } },
    });
    expect(cards).toContain('popovertarget="actions-art_abcdefghijklmnopqrstuvwxyz"');
    expect(cards).toContain('aria-label="Actions for Field trip"');
    expect(cards).toContain('id="actions-art_abcdefghijklmnopqrstuvwxyz" popover');
    expect(cards).toContain(
      '<a class="menu-item" href="/a/art_abcdefghijklmnopqrstuvwxyz/delete" data-delete-title="Field trip">',
    );
    expect(cards).toContain('<dialog id="delete-dialog" aria-labelledby="delete-title"');
    expect(cards).toContain('name="csrf" value="sample-session-csrf"');
    expect(cards).toContain('name="confirmation" type="text" required pattern="DELETE"');
    expect(cards).toContain("data-cancel autofocus>Cancel</button>");
    expect(cards).toContain("<span>Delete…</span>");
    expect(cards).toContain('href="/a/art_abcdefghijklmnopqrstuvwxyz">Field trip</a>');
    expect(cards).toContain('<span class="visually-hidden">Yours since </span>Nov 20, 2026');
    expect(cards).not.toContain('class="card-preview"');
    // No address bar: no lock, no shortened ID. The owner's actions follow the body, so focus
    // reaches them after the title and tags.
    expect(cards).not.toContain("card-bar");
    expect(cards).not.toContain("art_abcd…");
    expect(cards).toContain(
      '</div></div></div><div class="card-menu"><button class="quiet card-actions is-small"',
    );
    const list = renderHomePage({
      actorLabel: "Sam Rivera",
      assets,
      compact: true,
      owned: { list: { artifacts: [previewed("/api/artifacts/x/preview?v=1")], nextCursor: null } },
      shared: { list: { artifacts: [], nextCursor: null } },
    });
    expect(list).not.toContain("/preview?v=1");
  });
});

// One owned artifact with four values of one key, in Cards or List.
const tagged = (compact: boolean) =>
  renderHomePage({
    actorLabel: "Sam Rivera",
    assets,
    compact,
    vocabulary: {
      definitions: [{ key: "area", name: "Area", cardinality: "many", setBy: "properties.write" }],
      valuesInUse: {},
    },
    owned: {
      list: {
        artifacts: [
          {
            ...row("Garden plan", "owner", "Sam Rivera"),
            properties: { area: ["Garden", "Backyard", "Greenhouse", "Shed"] },
          },
        ],
        nextCursor: null,
      },
    },
    shared: { list: { artifacts: [], nextCursor: null } },
  });

describe("a card's tags", () => {
  test("share the meta line: the first value, then +n for the rest", () => {
    const html = tagged(false);
    expect(html).toContain('<div class="card-line"><span class="card-facts">');
    expect(html).toContain('<span class="prop-chip-text">Garden</span>');
    // One chip shows before the +n; the popover behind it lists every value.
    expect(html).toMatch(
      /<ul class="prop-chips" aria-label="Properties"><li><a [^>]*><span class="visually-hidden">Area: <\/span><span class="prop-chip-text">Garden<\/span><\/a><\/li><li><button class="prop-more"/,
    );
    expect(html).toContain('>+3<span class="visually-hidden">, show all 4 properties</span>');
    // Focus follows the DOM: the title, the chip, the +n, then the owner's actions.
    const card = html.slice(html.indexOf('<li class="artifact-card">'));
    const order = [
      'class="row-link"',
      'class="prop-chip"',
      'class="prop-more"',
      'popovertarget="actions-',
    ].map((each) => card.indexOf(each));
    expect(order.every((each) => each >= 0)).toBe(true);
    expect(order.toSorted((a, b) => a - b)).toEqual(order);
  });

  test("keep three values in a list row", () => {
    expect(tagged(true)).toContain(
      '>+1<span class="visually-hidden">, show all 4 properties</span>',
    );
  });
});

// Both sections paged, filtered and in the List view, so every kind of link the page builds shows.
const sortedPage = (sort?: "updated" | "created", compact = true) =>
  renderHomePage({
    actorLabel: "Sam Rivera",
    assets,
    compact,
    sort,
    vocabulary: {
      definitions: [
        {
          key: "status",
          name: "Status",
          cardinality: "one",
          setBy: "grants.manage",
          options: [{ id: "draft", name: "Draft" }],
        },
      ],
      valuesInUse: {},
    },
    filters: [{ key: "status", match: "value", value: "draft" }],
    owned: {
      list: { artifacts: [row("Field trip", "owner", "Sam Rivera")], nextCursor: "o3" },
      cursor: "o2",
    },
    shared: { list: { artifacts: [row("Menu", "viewer", "Avery")], nextCursor: "s2" } },
  });
const hrefs = (html: string) =>
  [...html.matchAll(/href="(\/\?[^"]*)"/g)].map((m) => m[1]!.replaceAll("&amp;", "&"));

describe("the home's sort", () => {
  test("defaults to last updated, which no built link spells out", () => {
    const html = sortedPage();
    expect(html).toContain(
      '<nav class="segmented sort-switch" aria-label="Sort artifacts"><a href="/?view=list&amp;property=status%3Ddraft" aria-current="true">Last updated</a><a href="/?view=list&amp;sort=created&amp;property=status%3Ddraft">Created</a></nav>',
    );
    expect(html).toContain("<span>Updated</span>");
    expect(html).toContain('<span class="visually-hidden">Updated </span>Nov 27, 2026</time>');
    const links = hrefs(html);
    expect(links.length).toBeGreaterThan(5);
    expect(links.filter((each) => each.includes("sort="))).toEqual([
      "/?view=list&sort=created&property=status%3Ddraft",
    ]);
    expect(html).not.toContain('name="sort"');
  });

  test("by created, marks Created, shows the join date and keeps sort=created everywhere", () => {
    const html = sortedPage("created");
    expect(html).toContain(
      '<a href="/?view=list&amp;sort=created&amp;property=status%3Ddraft" aria-current="true">Created</a>',
    );
    expect(html).toContain("<span>Yours since</span>");
    expect(html).toContain("<span>Shared</span>");
    expect(html).toContain(
      '<time class="since" datetime="2026-11-20T12:00:00.000Z"><span class="visually-hidden">Shared </span>Nov 20, 2026</time>',
    );
    expect(html).not.toContain("Nov 27, 2026");
    const links = hrefs(html);
    // The Last updated link is the one way back to the default.
    expect(links.filter((each) => !each.includes("sort=created"))).toEqual([
      "/?view=list&property=status%3Ddraft",
    ]);
    // The pager keeps the sort and the other section's page.
    expect(links).toContain("/?owned=o3&view=list&sort=created&property=status%3Ddraft#yours");
    expect(links).toContain(
      "/?owned=o2&shared=s2&view=list&sort=created&property=status%3Ddraft#shared",
    );
    // The view toggle keeps the cursors; the filter chips and Clear start from the top.
    expect(links).toContain("/?owned=o2&view=cards&sort=created&property=status%3Ddraft");
    expect(links).toContain("/?view=list&sort=created");
    // Apply submits the filter form, so the form carries the sort too.
    expect(html).toContain('<input type="hidden" name="sort" value="created">');
  });

  test("changing the sort starts both sections from the top", () => {
    for (const sort of ["updated", "created"] as const) {
      const html = sortedPage(sort);
      const nav = html.match(
        /<nav class="segmented sort-switch" aria-label="Sort artifacts">.*?<\/nav>/,
      )![0];
      expect(nav).not.toContain("owned=");
      expect(nav).not.toContain("shared=");
    }
  });

  test("dates cards by the order too", () => {
    expect(sortedPage("updated", false)).toContain(
      '<div class="card-meta"><div class="card-line"><span class="card-facts"><time class="since" datetime="2026-11-27T09:30:00.000Z"><span class="visually-hidden">Updated </span>Nov 27, 2026</time><span class="card-dot" aria-hidden="true">·</span><span class="revision"><span class="visually-hidden">Revision </span><span aria-hidden="true">r</span>3</span></span>',
    );
    expect(sortedPage("created", false)).toContain(
      '<span class="card-dot" aria-hidden="true">·</span><time class="since" datetime="2026-11-20T12:00:00.000Z"><span class="visually-hidden">Shared </span>Nov 20, 2026</time></span>',
    );
  });

  test("reads any sort but created as the default", () => {
    expect(homeSort(undefined)).toBe("updated");
    expect(homeSort("created")).toBe("created");
    expect(homeSort("updated")).toBe("updated");
    expect(homeSort("oldest")).toBe("updated");
    expect(homeSort("")).toBe("updated");
  });
});

// The library script copies the typed filter (`#filter=…`) onto the links its selector names, so a
// sort or layout switch keeps it; a layout or sort nav it does not select would drop the filter.
test("the library script keeps the typed filter on the sort and layout links", () => {
  // Read as text, as unstyled.test.ts reads the shell's CSS: the host never imports the shell.
  const root = new URL("../../../../../", import.meta.url).pathname;
  const script = readFileSync(`${root}packages/shell/src/admin/listing.ts`, "utf8");
  const selector = script.match(/const switches = "([^"]+)";/)?.[1] ?? "";
  const hooks = selector.split(",").map((each) => each.trim().match(/^\.([\w-]+) a$/)?.[1]);
  const html = sortedPage("created", false);
  const navs = [...html.matchAll(/<nav class="segmented ([\w-]+)" aria-label="([^"]+)">/g)];
  expect(navs.map(([, hook, label]) => [label, hooks.includes(hook)])).toEqual([
    ["Sort artifacts", true],
    ["Artifact layout", true],
  ]);
});

describe("the home's base filter", () => {
  const baseId = ArtifactId.parse(`art_${"b".repeat(26)}`);
  const other = ArtifactId.parse(`art_${"c".repeat(26)}`);
  const instance = (title: string, base: ArtifactId): ListedArtifact => ({
    ...row(title, "editor", "Avery"),
    id: ArtifactId.parse(`art_${title.toLowerCase().padEnd(26, "x")}`),
    base: { artifact: base },
  });
  const theBase: ListedArtifact = { ...row("Weekly plan", "owner", "Sam"), id: baseId };

  test("offers the bases the page's rows run on, titled when the base is listed", () => {
    const html = renderHomePage({
      actorLabel: "Sam",
      owned: { list: { artifacts: [theBase], nextCursor: null } },
      shared: {
        list: {
          artifacts: [instance("Sprint", baseId), instance("Roadmap", other)],
          nextCursor: null,
        },
      },
    });
    expect(html).toContain('<h2 id="prop-filter-title">Filter artifacts</h2>');
    expect(html).toContain(
      `<input type="radio" id="base-filter-0" name="base" value="${baseId}"><label for="base-filter-0">Weekly plan</label>`,
    );
    expect(html).toContain(
      `<label for="base-filter-1"><span class="is-id">${other}</span></label>`,
    );
    expect(html).toContain(
      '<input type="radio" id="base-filter-2" name="base" value="" checked><label for="base-filter-2">All artifacts</label>',
    );
    expect(html).not.toContain(`aria-label="Active filters"`);
  });

  test("shows an active base as a token and keeps it in every link but the clears", () => {
    const html = renderHomePage({
      actorLabel: "Sam",
      compact: true,
      base: baseId,
      filters: [{ key: "status", match: "has" }],
      shared: {
        list: { artifacts: [instance("Sprint", baseId)], nextCursor: "c2" },
      },
    });
    // The base's own row is not an instance, and no title came with the page: the token names it by ID.
    expect(html).toContain(
      `<a class="prop-token" href="/?view=list&amp;property=status"><span>Based on:</span> <span class="prop-token-value is-id">${baseId}</span>`,
    );
    expect(html).toContain(`value="${baseId}" checked>`);
    expect(html).toContain('<span class="prop-count">2</span>');
    // Removing the property keeps the base; both clears drop it.
    expect(html).toContain(`href="/?view=list&amp;base=${baseId}"><span>status:</span>`);
    expect(html).toContain('<a class="prop-clear" href="/?view=list">Clear filters</a>');
    expect(html).toContain(
      `href="/?shared=c2&amp;view=list&amp;base=${baseId}&amp;property=status#shared"`,
    );
    expect(html).toContain(`href="/?view=cards&amp;base=${baseId}&amp;property=status"`);
    expect(html).toContain(`<title>Artifacts, Based on: ${baseId}, status: any value`);
  });

  // The handler passes `baseTitle` from the directory's member-only read (consentArtifactQuery,
  // whose gate connections.test.ts holds against SQLite); absent for anyone without a role there.
  const filtered = (baseTitle?: string) =>
    renderHomePage({
      actorLabel: "Sam",
      base: baseId,
      ...(baseTitle === undefined ? {} : { baseTitle }),
      shared: { list: { artifacts: [instance("Sprint", baseId)], nextCursor: null } },
    });

  test("names the applied base by its title for a member of the base", () => {
    const html = filtered("Plan <weekly> & co");
    expect(html).toContain(
      `<span>Based on:</span> <span class="prop-token-value">Plan &lt;weekly&gt; &amp; co</span>`,
    );
    expect(html).toContain(
      `<input type="radio" id="base-filter-0" name="base" value="${baseId}" checked><label for="base-filter-0">Plan &lt;weekly&gt; &amp; co</label>`,
    );
    expect(html).toContain("<title>Artifacts, Based on: Plan &lt;weekly&gt; &amp; co");
    expect(html).not.toContain(`<span class="is-id">${baseId}</span>`);
  });

  test("keeps the applied base's ID for someone without a role on it", () => {
    const html = filtered();
    expect(html).toContain(
      `<span>Based on:</span> <span class="prop-token-value is-id">${baseId}</span>`,
    );
    expect(html).toContain(
      `value="${baseId}" checked><label for="base-filter-0"><span class="is-id">${baseId}</span></label>`,
    );
    expect(html).toContain(`<title>Artifacts, Based on: ${baseId}`);
  });

  test("with nothing matching, clearing drops the base too", () => {
    const html = renderHomePage({
      actorLabel: "Sam",
      base: baseId,
      shared: { list: { artifacts: [], nextCursor: null } },
    });
    expect(html).toContain("No artifacts match these filters");
    expect(html).toContain('<a href="/?view=cards">clear them all</a>');
  });

  test("listingUrl keeps the base after the sort and before the properties", () => {
    expect(
      listingUrl(
        { owned: "o1", shared: undefined },
        false,
        [{ key: "team", match: "missing" }],
        "created",
        baseId,
      ),
    ).toBe(`/?owned=o1&view=cards&sort=created&base=${baseId}&property=%21team`);
    expect(listingUrl({ owned: undefined, shared: undefined }, false)).toBe("/?view=cards");
  });
});
