import {
  ActorId,
  ArtifactId,
  Revision,
  type ListedArtifact,
  type PropertyList,
} from "@bricole/protocol";
import { describe, expect, test } from "bun:test";
import { listingUrl, renderHomePage } from "./home";
import {
  parseFilters,
  renderChips,
  renderFilterBar,
  renderPropertiesCard,
  showsCard,
  type ArtifactProperties,
  type PropertiesCard,
} from "./properties";

// A fictional host's vocabulary: a closed lifecycle owners set, a closed team, open tags, and a
// key the host disabled.
const vocabulary: PropertyList = {
  definitions: [
    {
      key: "status",
      name: "Status",
      description: "Where the work stands.",
      cardinality: "one",
      setBy: "grants.manage",
      options: [
        { id: "draft", name: "Draft" },
        { id: "canonical", name: "Canonical" },
        { id: "old", name: "Superseded", disabled: true },
      ],
    },
    {
      key: "team",
      name: "Team",
      cardinality: "many",
      setBy: "properties.write",
      options: [
        { id: "growth", name: "Growth" },
        { id: "infra", name: "Infra" },
      ],
    },
    {
      key: "tags",
      name: "Tags",
      description: "Free words.",
      cardinality: "many",
      setBy: "properties.write",
    },
    {
      key: "quarter",
      name: "Quarter",
      cardinality: "one",
      setBy: "properties.write",
      disabled: true,
    },
  ],
  valuesInUse: { tags: ["field notes", "Q4 <plan>"] },
};

const href = (filters: Parameters<typeof listingUrl>[2]) =>
  listingUrl({ owned: undefined, shared: undefined }, true, filters);

describe("parseFilters", () => {
  test("reads the three forms, splits at the first =, and drops repeats and junk", () => {
    expect(
      parseFilters([
        "status=draft",
        "!team",
        "tags",
        "tags=a=b",
        "tags=Field  Notes",
        "tags=field notes",
        "Bad=x",
        "status=",
        "",
        "!",
      ]),
    ).toEqual([
      { key: "status", match: "value", value: "draft" },
      { key: "team", match: "missing" },
      { key: "tags", match: "has" },
      { key: "tags", match: "value", value: "a=b" },
      { key: "tags", match: "value", value: "Field  Notes" },
    ]);
  });

  test("round-trips through the library's URL, cursors dropped and view kept", () => {
    const filters = parseFilters(["status=draft", "!team", "tags=one & two #3"]);
    const url = new URL(href(filters), "https://host.example");
    expect(url.searchParams.get("view")).toBe("list");
    expect(url.searchParams.has("owned")).toBe(false);
    expect(parseFilters(url.searchParams.getAll("property"))).toEqual(filters);
  });
});

describe("renderChips", () => {
  const properties: ArtifactProperties = {
    tags: ["field notes", "a <b>"],
    status: ["canonical"],
    team: ["growth", "infra"],
  };

  test("shows three values in key order, then a +n whose popover lists them all", () => {
    const html = renderChips({ id: "props-owned-x", properties, vocabulary, filters: [], href });
    expect(html.match(/class="prop-chip"/g)?.length).toBe(3 + 5);
    expect(html.indexOf("Canonical")).toBeLessThan(html.indexOf("Growth"));
    expect(html).toContain(
      '<button class="prop-more" type="button" popovertarget="props-owned-x">+2<span class="visually-hidden">, show all 5 properties</span></button>',
    );
    expect(html).toContain(
      '<div class="prop-pop" id="props-owned-x" popover role="group" aria-label="All 5 properties">',
    );
    expect(html).toContain(
      '<span class="visually-hidden">Status: </span><span class="prop-chip-text">Canonical</span>',
    );
    expect(html).toContain("a &lt;b&gt;");
    expect(html).not.toContain("a <b>");
  });

  test("a chip adds its filter to the page's", () => {
    const html = renderChips({
      id: "p",
      properties: { status: ["draft"] },
      vocabulary,
      filters: parseFilters(["!team"]),
      href,
    });
    expect(html).toContain('href="/?view=list&amp;property=%21team&amp;property=status%3Ddraft"');
    expect(html).not.toContain("prop-more");
  });

  test("an artifact with no values renders nothing, and an unknown key's value shows as an id", () => {
    expect(renderChips({ id: "p", properties: {}, vocabulary, filters: [], href })).toBe("");
    expect(renderChips({ id: "p", properties: undefined, vocabulary, filters: [], href })).toBe("");
    expect(
      renderChips({ id: "p", properties: { gone: ["x1"] }, vocabulary, filters: [], href }),
    ).toContain('class="prop-chip is-id"');
  });
});

describe("renderFilterBar", () => {
  test("renders nothing when no key is defined and nothing is filtered", () => {
    expect(
      renderFilterBar({
        vocabulary: { definitions: [], valuesInUse: {} },
        filters: [],
        view: "cards",
        href,
        summary: undefined,
      }),
    ).toBe("");
  });

  test("is a GET form of property checkboxes, one fieldset per enabled key", () => {
    const html = renderFilterBar({
      vocabulary,
      filters: [],
      view: "cards",
      href,
      summary: undefined,
    });
    expect(html).toContain('<form method="get" action="/">');
    expect(html).toContain('<input type="hidden" name="view" value="cards">');
    expect(html).toContain('name="property" value="status=draft"');
    expect(html).toContain('name="property" value="tags=Q4 &lt;plan&gt;"');
    expect(html).toContain('name="property" value="!team"');
    expect(html).toContain('<button class="action is-small" type="submit">Apply</button>');
    // A disabled key and a disabled option are not offered.
    expect(html).not.toContain("<legend>Quarter</legend>");
    expect(html).not.toContain("status=old");
    expect(html).not.toContain("prop-tokens");
  });

  test("checks active filters, carries the ones it doesn't offer, and lists them as tokens", () => {
    const filters = parseFilters(["status=old", "team=growth", "quarter=q3", "nokey", "!tags"]);
    const html = renderFilterBar({
      vocabulary,
      filters,
      view: "list",
      href,
      summary: "2 artifacts match",
    });
    expect(html).toContain(
      'value="status=old" checked><label for="prop-filter-status-2">Superseded <span class="prop-note">disabled</span>',
    );
    expect(html).toContain('value="team=growth" checked>');
    expect(html).toContain('value="!tags" checked>');
    expect(html).toContain('<input type="hidden" name="property" value="quarter=q3">');
    expect(html).toContain('<input type="hidden" name="property" value="nokey">');
    expect(html).toContain(
      '<span class="prop-count">5</span><span class="visually-hidden"> active</span>',
    );
    expect(html).toContain('<span>Team:</span> <span class="prop-token-value">Growth</span>');
    expect(html).toContain('<span>Tags:</span> <span class="prop-token-value">not set</span>');
    expect(html).toContain('<span class="prop-token-value">q3</span>');
    expect(html).toContain('<span>nokey:</span> <span class="prop-token-value">any value</span>');
    // Removing team=growth keeps the other four.
    expect(html).toContain(
      'href="/?view=list&amp;property=status%3Dold&amp;property=quarter%3Dq3&amp;property=nokey&amp;property=%21tags"',
    );
    expect(html).toContain('<a class="prop-clear" href="/?view=list">Clear filters</a>');
    expect(html).toContain('<p class="prop-summary">2 artifacts match</p>');
  });
});

const row = (title: string, properties?: ArtifactProperties): ListedArtifact => ({
  id: ArtifactId.parse(`art_${"c".repeat(26)}`),
  title,
  revision: Revision.parse(2),
  role: "editor",
  owners: [{ id: ActorId.parse(`act_${"a".repeat(26)}`), label: "Avery" }],
  since: "2026-11-20T12:00:00.000Z",
  updated: "2026-11-27T09:30:00.000Z",
  properties: properties ?? {},
});

describe("the home under property filters", () => {
  const assets = { scriptSrc: "/assets/library.js", styleHrefs: [] };
  const none = { list: { artifacts: [], nextCursor: null } };

  test("says when nothing matches, keeping the filter, the view switch and a way back", () => {
    const html = renderHomePage({
      actorLabel: "Sam",
      assets,
      owned: none,
      shared: none,
      vocabulary,
      filters: parseFilters(["status=draft"]),
    });
    expect(html).toContain("No artifacts match these filters");
    expect(html).not.toContain("No artifacts yet");
    expect(html).toContain('class="segmented view-switch"');
    expect(html).toContain('popovertarget="prop-filter"');
    expect(html).toContain("<title>Artifacts, Status: Draft: 0 artifacts match · Bricole</title>");
    // No rows to narrow, so no text filter.
    expect(html).not.toContain('id="host-filter-input"');
  });

  test("words an empty section for the filter, and puts chips beside a row's title", () => {
    const html = renderHomePage({
      actorLabel: "Sam",
      assets,
      compact: true,
      owned: none,
      shared: { list: { artifacts: [row("Field notes", { team: ["growth"] })], nextCursor: "n2" } },
      vocabulary,
      filters: parseFilters(["team=growth"]),
    });
    expect(html).toContain("None of yours match these filters.");
    expect(html).toContain('<div class="row-main"><a class="row-link"');
    expect(html).toContain("1 shown, more on the next page");
    // Paging keeps the filter.
    expect(html).toContain('href="/?shared=n2&amp;view=list&amp;property=team%3Dgrowth#shared"');
  });

  test("offers no filter on a host without keys, as before", () => {
    const html = renderHomePage({
      actorLabel: "Sam",
      assets,
      shared: { list: { artifacts: [row("Field notes")], nextCursor: null } },
      vocabulary: { definitions: [], valuesInUse: {} },
    });
    expect(html).not.toContain('popovertarget="prop-filter"');
    expect(html).not.toContain('class="prop-chips"');
    expect(html).toContain("<title>Artifacts · Bricole</title>");
  });
});

describe("renderPropertiesCard", () => {
  const values: ArtifactProperties = {
    status: ["canonical"],
    tags: ["field notes"],
    quarter: ["q3"],
  };
  const card = (extra: Partial<PropertiesCard>): PropertiesCard => ({
    vocabulary,
    values,
    canWrite: false,
    canManage: false,
    ...extra,
  });

  test("shows a viewer the values only", () => {
    const html = renderPropertiesCard(card({}));
    expect(html).toContain('<span class="prop-value-text">Canonical</span>');
    expect(html).not.toContain("prop-remove");
    expect(html).not.toContain("<form");
    // Keys without values are left out for someone who can't fill them.
    expect(html).not.toContain('data-key="team"');
  });

  test("offers a curator controls, disabled until the script binds them", () => {
    const html = renderPropertiesCard(card({ canWrite: true }));
    // Status is set by owners, so a contributor gets no control for it.
    expect(html).not.toContain('data-add="status"');
    expect(html).toContain(
      '<select class="input prop-control" id="prop-input-team" name="value" aria-describedby="prop-error-team" disabled><option value="">Choose…</option><option value="growth">Growth</option>',
    );
    expect(html).toContain('list="prop-suggest-tags" maxlength="100"');
    // The value it already holds is not suggested again.
    expect(html).toContain(
      '<datalist id="prop-suggest-tags"><option value="Q4 &lt;plan&gt;"></option></datalist>',
    );
    expect(html).toContain('data-remove="field notes" disabled>');
    expect(html).toContain("Remove field notes from Tags");
    expect(html).toContain('<p class="prop-none">None yet</p>');
    // A disabled key keeps its value removable and offers nothing new.
    expect(html).toContain("Takes no new values.");
    expect(html).toContain('data-remove="q3"');
    expect(html).not.toContain('data-add="quarter"');
    // The script binds a disabled key's Remove too.
    expect(html).toContain('"editable":["team","tags","quarter"]');
  });

  test("gives an owner the select for an owners' key, with one value to change", () => {
    const html = renderPropertiesCard(card({ canWrite: true, canManage: true }));
    expect(html).toContain('data-add="status"');
    expect(html).toContain(
      '<option value="draft">Draft</option></select><button class="secondary is-small" type="submit" disabled>Change</button>',
    );
    expect(html).not.toContain('<option value="old">');
  });

  test("keeps a closed key's select when every option is held, so a removal can offer one again", () => {
    const html = renderPropertiesCard(
      card({ values: { team: ["growth", "infra"] }, canWrite: true }),
    );
    expect(html).toContain(
      '<select class="input prop-control" id="prop-input-team" name="value" aria-describedby="prop-error-team" disabled><option value="">Every option is set</option></select>',
    );
  });

  test("tells a curator where keys come from when the host defines none", () => {
    const empty = card({
      vocabulary: { definitions: [], valuesInUse: {} },
      values: {},
      canWrite: true,
    });
    expect(showsCard(empty)).toBe(true);
    const html = renderPropertiesCard(empty);
    expect(html).toContain("A host admin defines them");
    // The CLI command the copy names must exist: bricole has no list, release or property command.
    expect(html).toContain(
      "A host admin defines them with <code>bunx bricole call define_property</code> or the <code>define_property</code> tool over MCP.",
    );
    expect(html).not.toMatch(/bricole (list|release|property)\b/);
    expect(showsCard(card({ vocabulary: { definitions: [], valuesInUse: {} }, values: {} }))).toBe(
      false,
    );
  });

  test("keeps the card's data inert inside its script tag", () => {
    const html = renderPropertiesCard(card({ values: { tags: ["</script><b>"] }, canWrite: true }));
    expect(html).toContain("\\u003c/script>\\u003cb>");
    expect(html.match(/<\/script>/g)?.length).toBe(1);
  });
});

test("uses stored spelling and describes the effect of a chip", () => {
  const filters = parseFilters(["STATUS=draft", "status=DRAFT", "tags=FIELD NOTES"]);
  const bar = renderFilterBar({ vocabulary, filters, view: "list", href, summary: undefined });
  expect(bar).toContain('<span class="prop-token-value">Draft</span>');
  expect(bar).toContain('<span class="prop-token-value">field notes</span>');
  const chips = renderChips({
    id: "p",
    properties: { status: ["draft"], tags: ["another"], team: ["growth"] },
    vocabulary,
    filters,
    href,
  });
  expect(chips).toContain('aria-current="true"');
  expect(chips).toContain("Tags: another — Adds to results");
  expect(chips).toContain("Team: Growth — Narrows results");
});
