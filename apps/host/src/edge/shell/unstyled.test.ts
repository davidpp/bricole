import {
  ActorId,
  ArtifactId,
  ConnectionId,
  Revision,
  TokenId,
  type ActorListing,
  type ConnectionListing,
  type NamedActor,
  type PropertyList,
  type ToolEntry,
} from "@bricole/protocol";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { revisionRecord } from "../../object/operations/stored-wire";
import { artifactResource } from "../oauth/resources";
import { renderActivity } from "./activity";
import { renderArtifactPage } from "./artifact";
import { renderConnectionsPage } from "./connections";
import { renderConsentErrorPage, renderConsentPage } from "./consent";
import { renderDeletionPage } from "./deletion";
import { emailSignInPage } from "./email-sign-in";
import { renderHomePage } from "./home";
import { acceptancePage, invitationDocument, managementPage } from "./invitations";
import { renderErrorPage, renderNotFoundPage, renderSignedOutPage } from "./notices";
import {
  renderConfirmDisable,
  renderConfirmRevokeAll,
  renderPeoplePage,
  renderPeopleUnavailable,
  renderPersonPage,
  renderTokenReceipt,
} from "./people";
import { parseFilters } from "./properties";
import { renderHistory, snapshotPage } from "./revisions";
import { renderSearch } from "./search";
import { renderSettingsPage } from "./settings";
import { rangeOf, renderArtifactUsage, renderUsage } from "./usage";
import { renderWebsitePage } from "./website";
import { memberPage, openerPage, visitorPage } from "./visit";

// Every class a host page writes has a rule in the CSS that page receives (its inline <style>, and
// on the artifact page the shell's stylesheets), unless a script finds the element by it. A class
// that nothing styles is a component or page rule that went missing, or a name that drifted. The
// pages are rendered with fictional data in their main states.

/** Classes a script finds an element by, or a test keys on, and nothing styles. */
const scriptHooks = new Set([
  // packages/shell/src/admin/listing.ts reads the sort and Cards/List links to keep the typed filter
  // in their fragment.
  "view-switch",
  "sort-switch",
  // packages/shell/src/admin/listing.ts filters Connected agents by `.connections .agent`.
  "connections",
  // packages/shell/src/common/copy.ts swaps the Copy button's label for "Copied".
  "copy-label",
  // artifact.test.ts reads the bar's revision number by it.
  "bar-revision-number",
]);

const shellCss = [
  "../../../../../packages/shell/src/chrome/shell.css",
  "../../../../../packages/shell/src/chrome/panel.css",
]
  .map((path) => readFileSync(new URL(path, import.meta.url).pathname, "utf8"))
  .join("\n");

function unstyled(html: string, extraCss = ""): string[] {
  const css =
    [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((m) => m[1]).join("\n") + extraCss;
  const styled = new Set(
    [...css.replace(/url\([^)]*\)|"[^"]*"/g, "").matchAll(/\.([a-zA-Z][\w-]*)/g)].map((m) => m[1]),
  );
  const markup = html.replace(/<(style|script)[\s\S]*?<\/\1>/g, "");
  const used = new Set(
    [...markup.matchAll(/\sclass=(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g)].flatMap((m) =>
      (m[1] ?? m[2] ?? m[3] ?? "").split(/\s+/).filter(Boolean),
    ),
  );
  return [...used].filter((name) => !styled.has(name) && !scriptHooks.has(name)).toSorted();
}

const ada = ActorId.parse(`act_${"a".repeat(26)}`);
const ben = ActorId.parse(`act_${"b".repeat(26)}`);
const artifact = ArtifactId.parse(`art_${"g".repeat(26)}`);
const live = `/a/${artifact}`;
const listed = {
  id: artifact,
  title: "Garden plan",
  revision: Revision.parse(3),
  role: "owner" as const,
  owners: [{ id: ada, label: "Ada Example" }],
  since: "2026-11-20T12:00:00.000Z",
  updated: "2026-11-27T09:30:00.000Z",
  properties: {},
};
const person = (id: ActorId, label: string, fields: Partial<ActorListing> = {}): ActorListing => ({
  id,
  label,
  canCreate: false,
  hostRole: "member",
  accessLinked: true,
  createdAt: "2026-10-02T09:12:00.000Z",
  disabledAt: null,
  ...fields,
});
const consent = {
  app: { kind: "domain", domain: "agent.example", selfDeclared: "Example Agent" },
  actorLabel: "ada@example.com",
  host: "pew.example.com",
  scopes: ["bricole:read", "bricole:write"],
  redirectHost: "127.0.0.1",
  redirectIsLoopback: true,
  form: { action: "/oauth/authorize", handle: "h", actor: ada, csrf: "c" },
} as const;

/** With the library script present, listing pages also draw their filter field. */
const libraryAssets = { scriptSrc: "/assets/library.js", styleHrefs: [] };

const vocabulary: PropertyList = {
  definitions: [
    {
      key: "stage",
      name: "Stage",
      cardinality: "one",
      setBy: "properties.write",
      options: [
        { id: "draft", name: "Draft" },
        { id: "final", name: "Final" },
      ],
    },
    { key: "tags", name: "Tags", cardinality: "many", setBy: "properties.write" },
  ],
  valuesInUse: { stage: ["draft"], tags: ["field notes"] },
} as unknown as PropertyList;
const classified = {
  ...listed,
  properties: { stage: ["draft"], tags: ["field notes", "spring", "beds", "soil"] },
};
const connection: ConnectionListing = {
  id: ConnectionId.parse(`con_${"c".repeat(26)}`),
  clientId: "https://agent.example/oauth/client-metadata",
  clientDomain: "agent.example",
  clientName: "Example Agent",
  redirectHost: "localhost",
  scopes: ["bricole:read", "bricole:write"],
  resource: "https://host.example/mcp",
  createdAt: "2026-11-12T09:00:00.000Z",
  lastUsedAt: "2026-11-20T09:00:00.000Z",
  revokedAt: null,
  revokedBy: null,
} as unknown as ConnectionListing;
const tool: ToolEntry = {
  name: "add_bed",
  title: "Add a bed",
  description: "Adds one garden bed.",
  inputSchema: { type: "object", properties: { label: { type: "string" } }, required: ["label"] },
  action: "data.write",
};
const named = new Map<string, NamedActor>([
  [ada, { id: ada, label: "Ada Example", kind: "person" }],
]);

// The Admin section's Usage at 7 days, Cloudflare's figures for fictional artifacts.
const usageView = { actorLabel: "Ada Example", admin: true };
const someUse = {
  requests: 2653,
  cpuMs: 12_400,
  duration: 812.5,
  rowsRead: 9000,
  rowsWritten: 340,
};
const hostUsage = {
  configured: true as const,
  from: "2026-11-24",
  to: "2026-11-30",
  usd: 0.0042,
  requestsByDay: [
    { day: "2026-11-24", requests: 120 },
    { day: "2026-11-30", requests: 9615 },
  ],
  prices: [
    {
      price: "workers.requests",
      product: "workers" as const,
      unit: "request",
      quantity: 9735,
      usd: 0.0029,
    },
    {
      price: "do.requests",
      product: "durable-objects" as const,
      unit: "request",
      quantity: 2700,
      usd: 0.0004,
    },
    { price: "kv.reads", product: "kv" as const, unit: "read", quantity: 0, usd: 0 },
  ],
  artifacts: [
    { artifact, title: "Garden plan", deleted: false, use: someUse, usd: 0.0012 },
    {
      artifact: ArtifactId.parse(`art_${"h".repeat(26)}`),
      title: null,
      deleted: true,
      use: someUse,
      usd: 0.0001,
    },
  ],
  unmapped: { objects: 2, use: someUse, usd: 0.00001 },
  host: { objects: 1, use: someUse, usd: 0.0003 },
};

const pages: Record<string, string> = {
  usage: renderUsage({ view: usageView, range: rangeOf(undefined)!, usage: hostUsage }),
  "usage, empty": renderUsage({
    view: usageView,
    range: rangeOf("30d")!,
    usage: { ...hostUsage, prices: [], artifacts: [] },
  }),
  "usage, not configured": renderUsage({
    view: usageView,
    range: rangeOf(undefined)!,
    usage: { configured: false },
  }),
  "usage, failed": renderUsage({ view: usageView, range: rangeOf(undefined)!, usage: undefined }),
  "usage, one artifact": renderArtifactUsage({
    view: usageView,
    range: rangeOf(undefined)!,
    id: artifact,
    usage: hostUsage,
  }),
  "usage, one artifact without use": renderArtifactUsage({
    view: usageView,
    range: rangeOf(undefined)!,
    id: ArtifactId.parse(`art_${"k".repeat(26)}`),
    usage: hostUsage,
  }),
  "home, cards": renderHomePage({
    assets: libraryAssets,
    actorLabel: "Ada Example",
    owned: { list: { artifacts: [listed], nextCursor: null } },
    shared: { list: { artifacts: [{ ...listed, role: "viewer" }], nextCursor: null } },
  }),
  "home, list": renderHomePage({
    assets: libraryAssets,
    actorLabel: "Ada Example",
    view: "list",
    owned: { list: { artifacts: [listed], nextCursor: null } },
    shared: { list: { artifacts: [], nextCursor: null } },
  } as Parameters<typeof renderHomePage>[0]),
  "home, empty": renderHomePage({
    assets: libraryAssets,
    actorLabel: "Ada Example",
    owned: { list: { artifacts: [], nextCursor: null } },
    shared: { list: { artifacts: [], nextCursor: null } },
  }),
  search: renderSearch("Ada Example", "garden", { artifacts: [listed], nextCursor: null }),
  "search, empty": renderSearch("Ada Example", "nothing", { artifacts: [], nextCursor: null }),
  settings: renderSettingsPage({
    actor: { label: "Ada Example", hostRole: "admin" },
    view: "cards",
    csrf: "c",
    saved: true,
    grants: [],
  }),
  connections: renderConnectionsPage({
    idle: "30 days",
    assets: libraryAssets,
    actorLabel: "Ada Example",
    origin: "https://host.example",
    csrf: "c",
    connections: [],
    titles: new Map(),
  }),
  consent: renderConsentPage(consent),
  "consent, one artifact": renderConsentPage({
    ...consent,
    artifact: { title: "Garden plan", owners: ["Ben Example"] },
  }),
  "consent, refused": renderConsentErrorPage({ title: "Could not connect", body: ["Expired."] }),
  people: renderPeoplePage({
    assets: libraryAssets,
    actorLabel: "Ada Example",
    viewer: ada,
    csrf: "c",
    actors: [
      person(ada, "Ada Example", { hostRole: "admin" }),
      person(ben, "Ben Example", { disabledAt: "2026-11-20T10:00:00.000Z" }),
    ],
    kinds: new Map([[ben, "agent"]]),
  }),
  "people, who can sign in": renderPeoplePage({
    actorLabel: "Ada Example",
    viewer: ada,
    csrf: "c",
    actors: [person(ada, "Ada Example", { hostRole: "admin" })],
    kinds: new Map(),
    admission: {
      state: {
        mode: "invite",
        entries: Array.from({ length: 13 }, (_, n) => ({
          entry: n === 0 ? "@example.com" : `person${n}@example.com`,
          addedBy: n === 1 ? null : ada,
          addedAt: "2026-12-01T09:00:00.000Z",
        })),
      },
      origin: "https://host.example",
    },
  }),
  "people, unavailable": renderPeopleUnavailable("Ada Example"),
  person: renderPersonPage({
    viewer: ada,
    actorLabel: "Ada Example",
    origin: "https://host.example",
    csrf: "c",
    target: person(ben, "Ben Example"),
    kind: "person",
    tokens: [],
    connections: [],
    labels: new Map([[ada, "Ada Example"]]),
  }),
  "token receipt": renderTokenReceipt({
    actorLabel: "Ada Example",
    target: person(ben, "Release bot", { accessLinked: false }),
    kind: "agent",
    issued: { token: "pat_fictional", tokenId: TokenId.parse(`tok_${"n".repeat(26)}`) },
  }),
  "confirm disable": renderConfirmDisable({
    actorLabel: "Ada Example",
    target: person(ben, "Ben Example"),
    self: false,
    csrf: "c",
  }),
  "confirm revoke all": renderConfirmRevokeAll({
    actorLabel: "Ada Example",
    target: person(ben, "Ben Example"),
    csrf: "c",
    apps: ["Codex"],
  }),
  artifact: renderArtifactPage({
    id: artifact,
    path: "/",
    artifactUrl: `https://host.example${live}`,
    title: "Garden plan",
    revision: 4,
    actor: { id: ada, label: "Ada Example" },
    actions: new Set([
      "artifact.read",
      "comments.read",
      "comments.write",
      "grants.manage",
      "artifact.publish",
    ]),
    people: [{ id: ada, label: "Ada Example", kind: "person", role: "owner" }],
    appOrigin: `http://art-${"g".repeat(26)}.localhost:8787`,
    csrfToken: "c",
    assets: { scriptSrc: "/assets/shell.js", styleHrefs: ["/assets/shell.css"] },
    mcp: undefined,
  } as unknown as Parameters<typeof renderArtifactPage>[0]),
  history: renderHistory("Ada Example", live, "Garden plan", 3, 3),
  revision: snapshotPage(
    "Ada Example",
    live,
    revisionRecord.parse({
      id: artifact,
      revision: 2,
      title: "Garden plan",
      createdAt: "2026-11-20T12:00:00.000Z",
      author: { id: ada, label: "Ada Example", kind: "person" },
      manifest: {
        files: [
          {
            path: "index.html",
            digest: `sha256:${"0".repeat(64)}`,
            size: 120,
            type: "text/html; charset=utf-8",
          },
        ],
        entry: "index.html",
      },
      manifestDigest: `sha256:${"1".repeat(64)}`,
    }),
  ),
  activity: renderActivity({ actorLabel: "Ada Example", reader: ada, live, title: "Garden plan" }),
  website: renderWebsitePage({
    actorLabel: "Ada Example",
    artifact,
    site: {
      headRevision: 3,
      liveRevision: 2,
      url: "https://garden.example",
      customUrls: [],
      title: "Garden plan",
    },
    csrf: "c",
  }),
  "website, offline": renderWebsitePage({
    actorLabel: "Ada Example",
    artifact,
    site: {
      headRevision: 3,
      liveRevision: null,
      url: "https://garden.example",
      customUrls: [],
      title: "Garden plan",
    },
    csrf: "c",
  }),
  delete: renderDeletionPage({
    actorLabel: "Ada Example",
    artifact,
    title: "Garden plan",
    pending: false,
    csrf: "c",
  }),
  "delete, pending": renderDeletionPage({
    actorLabel: "Ada Example",
    artifact,
    title: "Garden plan",
    pending: true,
    csrf: "c",
  }),
  invitations: invitationDocument(
    "Invite by email",
    "Ada Example",
    managementPage(
      live,
      "",
      "7 days",
      [
        { id: "1", email: "ben@example.com", role: "viewer", expires: "2026-12-06T12:00:00.000Z" },
      ] as unknown as Parameters<typeof managementPage>[3],
      "Invitation sent.",
    ),
  ),
  "invitation, refused draft": invitationDocument(
    "Invite by email",
    "Ada Example",
    managementPage(live, "", "7 days", [], undefined, {
      email: "nope",
      role: "viewer",
      invalid: "email",
    }),
  ),
  "invitation offer": invitationDocument(
    "Artifact invitation",
    "Ben Example",
    acceptancePage({ id: "1", title: "Garden plan", email: "ben@example.com", role: "viewer" }, ""),
  ),
  "home, classified and filtered": renderHomePage({
    assets: libraryAssets,
    actorLabel: "Ada Example",
    owned: { list: { artifacts: [classified], nextCursor: "next" } },
    shared: { list: { artifacts: [], nextCursor: null } },
    vocabulary,
    filters: parseFilters(["stage=draft"]),
  } as unknown as Parameters<typeof renderHomePage>[0]),
  "connections, one agent": renderConnectionsPage({
    idle: "30 days",
    assets: libraryAssets,
    actorLabel: "Ada Example",
    origin: "https://host.example",
    csrf: "c",
    connections: [connection],
    titles: new Map(),
  }),
  "person, with connections": renderPersonPage({
    viewer: ada,
    actorLabel: "Ada Example",
    origin: "https://host.example",
    csrf: "c",
    target: person(ben, "Ben Example"),
    kind: "person",
    tokens: [],
    connections: [connection],
    labels: new Map([[ada, "Ada Example"]]),
  }),
  "artifact, tools and properties": renderArtifactPage({
    id: artifact,
    path: "/",
    artifactUrl: `https://host.example${live}`,
    title: "Garden plan",
    revision: 4,
    actor: { id: ada, label: "Ada Example" },
    actions: new Set(["artifact.read", "data.write", "properties.write", "comments.read"]),
    people: [
      { id: ada, label: "Ada Example", kind: "person", role: "owner" },
      { id: ben, label: "Ben Example", kind: "agent", role: "contributor" },
    ],
    appOrigin: `http://art-${"g".repeat(26)}.localhost:8787`,
    csrfToken: "c",
    assets: undefined,
    mcp: { server: artifactResource("https://host.example", artifact), tools: [tool], revision: 4 },
    properties: { vocabulary, values: { stage: ["draft"] }, canWrite: true, canManage: true },
  } as unknown as Parameters<typeof renderArtifactPage>[0]),
  "activity, a page of events": renderActivity({
    actorLabel: "Ada Example",
    reader: ada,
    live,
    title: "Garden plan",
    page: {
      after: 0,
      next: 3,
      names: named,
      events: [
        {
          seq: 1,
          at: "2026-11-27T17:30:00.000Z",
          type: "artifact.published",
          actor: ada,
          credential: { kind: "session" },
          refs: { revision: 2 },
        },
        {
          seq: 2,
          at: "2026-11-27T17:31:00.000Z",
          type: "tool.called",
          actor: ben,
          credential: { kind: "token" },
          refs: { call: 1, tool: "add_bed" },
        },
        {
          seq: 3,
          at: "2026-11-27T17:32:00.000Z",
          type: "tool.finished",
          actor: ben,
          credential: { kind: "token" },
          refs: { call: 1, tool: "add_bed", outcome: "ok" },
        },
      ],
    },
  } as unknown as Parameters<typeof renderActivity>[0]),
  "email sign-in": emailSignInPage("/", { error: "That address is not valid.", invalid: true }),
  "email code": emailSignInPage("/", { step: "code", email: "ada@example.com", resent: true }),
  "not found": renderNotFoundPage({ actorLabel: "Ada Example" }),
  "share link opener": openerPage("n"),
  "share link member": memberPage("n", artifact),
  "share link visitor": visitorPage({
    nonce: "n",
    artifact,
    title: "Garden plan",
    path: "/",
    appOrigin: `http://art-${"g".repeat(26)}.localhost:8787`,
    assets: { scriptSrc: "/assets/shell.js", styleHrefs: [] },
    signedIn: false,
  }),
  "artifact, share link with a password": renderArtifactPage({
    id: artifact,
    path: "/",
    artifactUrl: `https://host.example${live}`,
    title: "Garden plan",
    revision: 4,
    actor: { id: ada, label: "Ada Example" },
    actions: new Set(["artifact.read", "grants.manage"]),
    people: [{ id: ada, label: "Ada Example", kind: "person", role: "owner" }],
    appOrigin: `http://art-${"g".repeat(26)}.localhost:8787`,
    csrfToken: "c",
    assets: undefined,
    mcp: undefined,
    shareLink: {
      manage: true,
      artifact,
      csrf: "c",
      maxLinkMs: 366 * 24 * 60 * 60 * 1000,
      link: {
        enabled: true,
        url: `https://host.example/s/${artifact}#${"k".repeat(43)}`,
        expiresAt: "2026-12-24T04:59:59.999Z",
        password: true,
        version: 2,
      },
    },
  } as unknown as Parameters<typeof renderArtifactPage>[0]),
  "artifact, share link for a member": renderArtifactPage({
    id: artifact,
    path: "/",
    artifactUrl: `https://host.example${live}`,
    title: "Garden plan",
    revision: 4,
    actor: { id: ben, label: "Ben Example" },
    actions: new Set(["artifact.read", "people.list"]),
    people: [{ id: ada, label: "Ada Example", kind: "person", role: "owner" }],
    appOrigin: `http://art-${"g".repeat(26)}.localhost:8787`,
    csrfToken: "c",
    assets: undefined,
    mcp: undefined,
    shareLink: { manage: false, access: "link" },
  } as unknown as Parameters<typeof renderArtifactPage>[0]),
  "signed out": renderSignedOutPage({ reason: "rejected", retryHref: "/auth/sign-in" }),
  error: renderErrorPage({ actorLabel: "Ada Example" }),
};

for (const [name, html] of Object.entries(pages))
  test(`every class on ${name} has a rule`, () => {
    expect(unstyled(html, name.startsWith("artifact") ? shellCss : "")).toEqual([]);
    // A component call left inside a quoted string reaches the page as text.
    expect(html).not.toContain("${");
  });

/** What a sheet holds outside its `@layer name { … }` wrappers, comments and imports aside. */
function unlayered(css: string): string {
  let rest = css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/@import [^;]+;/g, "");
  let out = "";
  for (;;) {
    const at = rest.search(/@layer [\w-]+\s*\{/);
    if (at === -1) return (out + rest).replace(/@layer [\w\s,-]+;/g, "").trim();
    out += rest.slice(0, at);
    let depth = 0;
    let i = rest.indexOf("{", at);
    for (; i < rest.length; i++) {
      if (rest[i] === "{") depth++;
      if (rest[i] === "}" && --depth === 0) break;
    }
    rest = rest.slice(i + 1);
  }
}

test("every rule on every page and in the shell's stylesheets sits in a cascade layer", () => {
  for (const html of Object.values(pages))
    for (const [, css] of html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g))
      expect(unlayered(css!)).toBe("");
  expect(unlayered(shellCss)).toBe("");
});
