import { ActorId, ArtifactId, TokenId, type ActorListing } from "@bricole/protocol";
import { expect, test } from "bun:test";
import {
  renderConfirmDisable,
  renderConfirmRevokeAll,
  renderConfirmSelfDemote,
  renderPeoplePage,
  renderPeopleUnavailable,
  renderPersonPage,
  renderPersonUnavailable,
  renderTokenReceipt,
} from "./people";
import { rangeOf, renderArtifactUsage, renderUsage } from "./usage";

// Every Admin page shares one frame: the same <main>, the switch on its own line
// before the title, the way back beside it on a page inside, and a head that holds only the
// page's own actions. Fictional actors and figures.

const ada = ActorId.parse(`act_${"a".repeat(26)}`);
const ben = ActorId.parse(`act_${"b".repeat(26)}`);
const garden = ArtifactId.parse(`art_${"g".repeat(26)}`);
const person = (id: ActorId, label: string): ActorListing => ({
  id,
  label,
  canCreate: false,
  hostRole: "member",
  accessLinked: true,
  createdAt: "2026-10-02T09:12:00.000Z",
  disabledAt: null,
});
const view = { actorLabel: "Ada Example", admin: true };
const week = rangeOf(undefined)!;
const use = { requests: 40, cpuMs: 900, duration: 12, rowsRead: 300, rowsWritten: 8 };
const usage = {
  configured: true as const,
  from: "2026-11-24",
  to: "2026-11-30",
  usd: 0.001,
  requestsByDay: [{ day: "2026-11-30", requests: 40 }],
  prices: [],
  artifacts: [{ artifact: garden, title: "Garden plan", deleted: false, use, usd: 0.001 }],
  unmapped: { objects: 0, use, usd: 0 },
  host: { objects: 1, use, usd: 0 },
};

const sectionPages = {
  usage: renderUsage({ view, range: week, usage }),
  "usage, failed": renderUsage({ view, range: week, usage: undefined }),
  "usage, not configured": renderUsage({ view, range: week, usage: { configured: false } }),
  people: renderPeoplePage({
    actorLabel: "Ada Example",
    viewer: ada,
    csrf: "c",
    actors: [person(ada, "Ada Example"), person(ben, "Ben Example")],
    kinds: new Map(),
  }),
  "people, unavailable": renderPeopleUnavailable("Ada Example"),
};
const insidePages = {
  "one artifact": renderArtifactUsage({ view, range: rangeOf("30d")!, id: garden, usage }),
  person: renderPersonPage({
    viewer: ada,
    actorLabel: "Ada Example",
    origin: "https://host.example",
    csrf: "c",
    target: person(ben, "Ben Example"),
    kind: "person",
    tokens: [],
    connections: [],
    labels: new Map(),
  }),
  "person, unavailable": renderPersonUnavailable({
    actorLabel: "Ada Example",
    target: person(ben, "Ben Example"),
    text: "Ben Example’s page couldn’t load.",
  }),
  "token receipt": renderTokenReceipt({
    actorLabel: "Ada Example",
    target: person(ben, "Release bot"),
    kind: "agent",
    issued: { token: "pat_fictional", tokenId: TokenId.parse(`tok_${"n".repeat(26)}`) },
  }),
};
const confirmations = {
  disable: renderConfirmDisable({
    actorLabel: "Ada Example",
    target: person(ben, "Ben Example"),
    self: false,
    csrf: "c",
  }),
  "revoke all": renderConfirmRevokeAll({
    actorLabel: "Ada Example",
    target: person(ben, "Ben Example"),
    csrf: "c",
    apps: ["Example Agent"],
  }),
  "self demote": renderConfirmSelfDemote({
    actorLabel: "Ada",
    actor: ada,
    csrf: "c",
    to: "member",
  }),
};
const every = { ...sectionPages, ...insidePages, ...confirmations };

const mainTag = (html: string) => html.match(/<main [^>]*>/)?.[0];
const bar = (html: string) => html.match(/<div class="section-bar">([\s\S]*?)<\/div>/)?.[1] ?? "";
// The switch with its current mark taken out, so a Usage page and a People page compare equal.
const switchShape = (html: string) =>
  bar(html)
    .match(/<nav [\s\S]*?<\/nav>/)?.[0]
    .replace(/ aria-current="(page|true)"/, "");
const pageHead = (html: string) => html.match(/<header class="page-head">[\s\S]*?<\/header>/)?.[0];

test("every Admin page has the same <main> and the same switch, before its title", () => {
  const first = Object.values(every)[0]!;
  for (const [name, html] of Object.entries(every)) {
    expect([name, mainTag(html)]).toEqual([name, mainTag(first)]);
    expect([name, switchShape(html)]).toEqual([name, switchShape(first)]);
    expect(html.indexOf('class="section-bar"')).toBeLessThan(html.indexOf("<h1"));
    // The head holds the page's own actions only.
    expect(pageHead(html)).not.toContain("segmented");
    expect(pageHead(html)).not.toContain("Back to");
  }
  expect(mainTag(first)).toBe('<main id="main-content" tabindex="-1" class="column wide">');
});

test("the switch marks the section's own page, and a page inside it as being in it", () => {
  expect(bar(sectionPages.usage)).toContain('<a href="/usage" aria-current="page">Usage</a>');
  expect(bar(sectionPages.people)).toContain('<a href="/people" aria-current="page">People</a>');
  expect(bar(insidePages.person)).toContain('<a href="/people" aria-current="true">People</a>');
  expect(bar(confirmations.disable)).toContain('<a href="/people" aria-current="true">People</a>');
});

test("a page inside a section page shows its way back beside the switch", () => {
  for (const html of Object.values(sectionPages)) expect(bar(html)).not.toContain("Back to");
  expect(bar(insidePages["one artifact"])).toContain('href="/usage?range=30d"');
  expect(bar(insidePages["one artifact"])).toContain("Back to </span>Usage</span></a>");
  expect(bar(insidePages.person)).toContain('aria-label="Back to People"');
  expect(bar(insidePages["token receipt"])).toContain('aria-label="Back to People"');
  expect(bar(insidePages["person, unavailable"])).toContain('aria-label="Back to People"');
  expect(insidePages["person, unavailable"]).toContain('role="alert"');
  // A confirmation's way back is its Cancel, to the person.
  expect(bar(confirmations.disable)).not.toContain("Back to");
  expect(confirmations.disable).toContain('class="section-body is-narrow"');
  expect(sectionPages.people).toContain('class="section-body"');
});

test("People keeps Add an agent in its head", () => {
  expect(pageHead(sectionPages.people)).toContain('href="#add-agent"');
});
