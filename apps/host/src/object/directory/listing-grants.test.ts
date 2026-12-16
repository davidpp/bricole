import { Database, type SQLQueryBindings } from "bun:sqlite";
import { beforeEach, expect, test } from "bun:test";
import {
  ActorId,
  ArtifactId,
  Revision,
  canonicalListingScope,
  sameListingScope,
} from "@bricole/protocol";
import {
  allowListing,
  listForPage,
  listingAccess,
  listingGrantsOf,
  listHostListingGrants,
  removeHostListingGrant,
  revokeListing,
  setHostListingGrant,
} from "./listing-grants";
import { putArtifact, putMembership, putProperties } from "./listing-write";
import { directory } from "./migrations/0001-directory";
import { connections } from "./migrations/0002-connections";
import { consentDecisions } from "./migrations/0003-consent-decisions";
import { publishCredentials } from "./migrations/0004-publish-credentials";
import { actorDisabled } from "./migrations/0005-actor-disabled";
import { bricoleSessions } from "./migrations/0006-bricole-sessions";
import { publishCredentialSources } from "./migrations/0007-publish-credential-sources";
import { deletedArtifacts } from "./migrations/0008-deleted-artifacts";
import { hostRoles } from "./migrations/0009-host-roles";
import { artifactPreviews } from "./migrations/0010-artifact-previews";
import { sessionEmail } from "./migrations/0011-session-email";
import { properties } from "./migrations/0012-properties";
import { usage } from "./migrations/0013-usage";
import { listingGrants } from "./migrations/0014-listing-grants";
import { artifactUpdated } from "./migrations/0016-artifact-updated";
import { artifactBase } from "./migrations/0018-artifact-base";
import { artifactServed } from "./migrations/0019-artifact-served";
import type { Acting, ListingRead } from "./rpc";

// Which pages may list a viewer's artifacts is decided by these statements against the
// directory's rows, so they run on SQLite, the engine a Durable Object runs. The relay,
// the forms and the operations that reach them are checked on the local Worker.

let db: Database;
const id = (letter: string) => ArtifactId.parse(`art_${letter.repeat(26)}`);
const actor = (letter: string) => ActorId.parse(`act_${letter.repeat(26)}`);
const avery = actor("a"); // a member, the viewer
const blake = actor("b"); // an admin, also a member
const casey = actor("c"); // not a member of the page
const drew = actor("e"); // an admin, a member of nothing
const page = id("p");
const [alpha, beta, both, other] = [id("a"), id("b"), id("c"), id("d")];
const sessionOf = (who: ActorId) => `digest-${who}`;
const viewer = (who: ActorId) => ({ actor: who, session: sessionOf(who) });
const admin: Acting = {
  kind: "actor",
  actor: blake,
  source: { kind: "session", digest: sessionOf(blake) },
};

function storage(): DurableObjectStorage {
  const sql = {
    exec(query: string, ...bindings: SQLQueryBindings[]) {
      if (bindings.includes(undefined as never)) throw new TypeError("undefined is not bindable");
      const rows = db.query(query).all(...bindings) as Record<string, SqlStorageValue>[];
      let next = 0;
      return {
        toArray: () => rows,
        next: () =>
          next < rows.length
            ? { done: false, value: rows[next++] }
            : { done: true, value: undefined },
      };
    },
  };
  return {
    sql,
    transactionSync: <T>(body: () => T): T => db.transaction(body)(),
  } as unknown as DurableObjectStorage;
}

let revision = 0;
/** What each artifact's head asks to list as it serves now, as its object would answer. */
let heads: Map<ArtifactId, string[] | null>;
const asks = (artifact: ArtifactId) => heads.get(artifact) ?? null;

/** A head delivered as the artifact's object delivers it, asking for `listing`. */
function deliver(
  artifact: ArtifactId,
  listing: string[] | null = null,
  tags: Record<string, string[]> = {},
) {
  heads.set(artifact, listing);
  const s = storage();
  putArtifact(
    s.sql,
    artifact,
    `Title of ${artifact}`,
    Revision.parse(++revision),
    null,
    listing,
    null,
  );
  putProperties(s.sql, {
    id: artifact,
    title: "",
    revision: Revision.parse(revision),
    properties: tags,
    propertiesVersion: revision,
  });
}

let seq = 0;
const member = (who: ActorId, artifact: ArtifactId, role: "owner" | "viewer" | null = "viewer") =>
  putMembership(
    storage().sql,
    artifact,
    who,
    role,
    new Date(Date.UTC(2026, 10, 29, 10, 0, ++seq)).toISOString(),
    seq,
  );

beforeEach(() => {
  heads = new Map();
  db = new Database(":memory:");
  for (const migration of [
    directory,
    connections,
    consentDecisions,
    publishCredentials,
    actorDisabled,
    bricoleSessions,
    publishCredentialSources,
    deletedArtifacts,
    hostRoles,
    artifactPreviews,
    sessionEmail,
    properties,
    usage,
    listingGrants,
    artifactUpdated,
    artifactBase,
    artifactServed,
  ])
    db.run(migration);
  for (const [who, role] of [
    [avery, "member"],
    [blake, "admin"],
    [casey, "member"],
    [drew, "admin"],
  ] as const) {
    db.run("INSERT INTO actors (id, label, host_role, created_at) VALUES (?, ?, ?, ?)", [
      who,
      `${who}@example.com`,
      role,
      "2026-11-20T08:00:00.000Z",
    ]);
    db.run("INSERT INTO sessions (digest, actor, created_at, expires_at) VALUES (?, ?, ?, ?)", [
      sessionOf(who),
      who,
      "2026-11-29T08:00:00.000Z",
      "2099-01-01T00:00:00.000Z",
    ]);
  }
  deliver(page, ["project=Apollo"]);
  deliver(alpha, null, { project: ["apollo"] });
  deliver(beta, null, { project: ["Gemini"] });
  deliver(both, null, { project: ["Apollo", "Gemini"] });
  deliver(other);
  for (const who of [avery, blake]) {
    member(who, page);
    for (const artifact of [alpha, beta, both, other]) member(who, artifact, "owner");
  }
  member(casey, alpha, "owner");
});

const reads = (property?: string[]): ListingRead[] => [
  { relation: "owned", after: undefined, count: 100, ...(property ? { property } : {}) },
  { relation: "shared", after: undefined, count: 100, ...(property ? { property } : {}) },
];

/** The IDs the page lists for `who`, owned then shared, or the refusal. */
function listed(who: ActorId, property?: string[]) {
  const answer = listForPage(storage(), who, page, reads(property), asks(page));
  return answer.ok
    ? answer.value.flatMap(({ rows }) => rows.map((row) => row.id)).toSorted()
    : answer.error;
}

test("a scope is canonical: values folded, sorted and deduplicated", () => {
  expect(canonicalListingScope(["project= Apollo ", "!draft", "project=apollo", "kind"])).toEqual([
    "!draft",
    "kind",
    "project=apollo",
  ]);
  expect(listingAccess(storage().sql, { artifact: page, actor: avery }).declared).toEqual([
    "project=apollo",
  ]);
  expect(sameListingScope(["kind", "project=apollo"], ["kind", "project=apollo"])).toBe(true);
  expect(sameListingScope(["kind"], ["kind", "project=apollo"])).toBe(false);
  expect(sameListingScope([], [])).toBe(true);
});

test("without a grant the page lists nothing, and a non-member is refused even with one", () => {
  expect(listed(avery)).toEqual({ error: "not-allowed" });
  expect(setHostListingGrant(storage(), page, admin, asks(page)).ok).toBe(true);
  expect(listed(casey)).toEqual({ error: "not-allowed" });
});

test("after the viewer allows it, only rows in scope are listed, never the page itself", () => {
  const shown = canonicalListingScope(["project=Apollo"]);
  expect(allowListing(storage(), viewer(avery), page, shown, false)).toEqual({
    ok: true,
    value: { scope: ["project=apollo"], hostWide: false },
  });
  expect(listed(avery)).toEqual([alpha, both].toSorted());
  // Blake allowed nothing, and Avery's grant is Avery's alone.
  expect(listed(blake)).toEqual({ error: "not-allowed" });
});

test("a call's filters narrow the grant and cannot widen it, even on the grant's own key", () => {
  allowListing(storage(), viewer(avery), page, ["project=apollo"], false);
  // A filter ORs one key's values, so concatenating the lists would list beta too.
  expect(listed(avery, ["project=Gemini"])).toEqual([both]);
  expect(listed(avery, ["!project"])).toEqual([]);
  expect(listed(avery, ["project=apollo"])).toEqual([alpha, both].toSorted());
});

test("an empty scope lists everything but the page", () => {
  deliver(page, []);
  allowListing(storage(), viewer(avery), page, [], false);
  expect(listed(avery)).toEqual([alpha, beta, both, other].toSorted());
});

test("any change to the page's request leaves its grant inert until allowed again", () => {
  allowListing(storage(), viewer(avery), page, ["project=apollo"], false);
  expect(listed(avery)).toEqual([alpha, both].toSorted());
  // A wider request, then a narrower one: neither answers in the old scope.
  for (const asked of [[], ["project=apollo", "!draft"]]) {
    deliver(page, asked);
    expect(listed(avery)).toEqual({ error: "not-allowed" });
    const access = listingAccess(storage().sql, { artifact: page, actor: avery });
    expect(access.declared).toEqual(canonicalListingScope(asked));
    expect(access.granted).toEqual({ scope: ["project=apollo"], hostWide: false });
  }
  // The same request again answers again, without a new consent.
  deliver(page, ["project=Apollo"]);
  expect(listed(avery)).toEqual([alpha, both].toSorted());
});

test("a form submitted against a head the index has not heard of yet answers once it has", () => {
  // The edge read the head's new request, project=gemini, from the artifact itself; the index
  // still holds project=apollo, so the grant lists nothing until that publish is delivered.
  allowListing(storage(), viewer(avery), page, ["project=gemini"], false);
  expect(listed(avery)).toEqual({ error: "not-allowed" });
  deliver(page, ["project=gemini"]);
  expect(listed(avery)).toEqual([beta, both].toSorted());
});

test("a form submitted just before a publish goes inert once that publish is delivered", () => {
  // The edge read project=apollo from the head; a publish asking for more landed right after.
  allowListing(storage(), viewer(avery), page, ["project=apollo"], false);
  expect(listed(avery)).toEqual([alpha, both].toSorted());
  deliver(page, []);
  expect(listed(avery)).toEqual({ error: "not-allowed" });
});

test("revoking closes the page's listing", () => {
  allowListing(storage(), viewer(avery), page, ["project=apollo"], false);
  expect(revokeListing(storage(), viewer(avery), page, false)).toEqual({ ok: true, value: true });
  expect(listed(avery)).toEqual({ error: "not-allowed" });
  expect(revokeListing(storage(), viewer(avery), page, false)).toEqual({ ok: true, value: false });
});

test("the allow refuses a non-member and an ended session", () => {
  expect(allowListing(storage(), viewer(casey), page, ["project=apollo"], false)).toEqual({
    ok: false,
    error: { error: "not-member" },
  });
  db.run("DELETE FROM sessions WHERE actor = ?", [avery]);
  expect(allowListing(storage(), viewer(avery), page, ["project=apollo"], false)).toEqual({
    ok: false,
    error: { error: "credential-ended" },
  });
});

test("only listing.grant allows or revokes for everyone; a viewer's own grant wins", () => {
  expect(allowListing(storage(), viewer(avery), page, ["project=apollo"], true)).toEqual({
    ok: false,
    error: { error: "not-permitted" },
  });
  expect(allowListing(storage(), viewer(blake), page, ["project=apollo"], true).ok).toBe(true);
  expect(listed(avery)).toEqual([alpha, both].toSorted());
  expect(listingAccess(storage().sql, { artifact: page, actor: avery })).toEqual({
    declared: ["project=apollo"],
    granted: { scope: ["project=apollo"], hostWide: true },
    hostWide: { scope: ["project=apollo"] },
    canGrantEveryone: false,
  });
  expect(listingAccess(storage().sql, { artifact: page, actor: blake }).canGrantEveryone).toBe(
    true,
  );
  // Avery's own grant decides for Avery over the host's: once it is stale, Avery is asked again
  // even though the host's grant is current.
  allowListing(storage(), viewer(avery), page, ["project=gemini"], false);
  expect(listed(avery)).toEqual({ error: "not-allowed" });
  expect(
    listingGrantsOf(storage().sql, { actor: avery }).map((g) => [g.scope, g.hostWide]),
  ).toEqual([
    [["project=gemini"], false],
    [["project=apollo"], true],
  ]);
  expect(revokeListing(storage(), viewer(avery), page, true)).toEqual({
    ok: false,
    error: { error: "not-permitted" },
  });
  expect(revokeListing(storage(), viewer(blake), page, true)).toEqual({ ok: true, value: true });
  expect(listingAccess(storage().sql, { artifact: page, actor: avery }).hostWide).toBeNull();
});

test("the host-wide operations take the head's scope and refuse a page asking nothing", () => {
  const set = setHostListingGrant(storage(), page, admin, asks(page));
  expect(set.ok && set.value).toMatchObject({
    artifact: page,
    scope: ["project=apollo"],
    grantedBy: blake,
  });
  expect(setHostListingGrant(storage(), other, admin, asks(other))).toEqual({
    ok: false,
    error: { error: "not-declared" },
  });
  expect(setHostListingGrant(storage(), id("z"), admin, asks(id("z")))).toEqual({
    ok: false,
    error: { error: "no-artifact" },
  });
  const byAvery: Acting = {
    kind: "actor",
    actor: avery,
    source: { kind: "session", digest: sessionOf(avery) },
  };
  expect(setHostListingGrant(storage(), page, byAvery, asks(page))).toEqual({
    ok: false,
    error: { error: "not-permitted" },
  });
  expect(removeHostListingGrant(storage(), page, admin).ok).toBe(true);
  expect(removeHostListingGrant(storage(), page, admin)).toEqual({
    ok: false,
    error: { error: "no-grant" },
  });
});

test("settings keep a grant on an artifact the viewer left, revocable and unnamed", () => {
  allowListing(storage(), viewer(avery), page, ["project=apollo"], false);
  allowListing(storage(), viewer(blake), page, ["project=apollo"], true);
  member(avery, page, null);
  // Avery's own row stays, without the title; the host's row on a page Avery left is not shown.
  expect(listingGrantsOf(storage().sql, { actor: avery })).toEqual([
    {
      artifact: page,
      title: null,
      scope: ["project=apollo"],
      hostWide: false,
      grantedAt: expect.any(String),
    },
  ]);
  expect(listed(avery)).toEqual({ error: "not-allowed" });
  expect(revokeListing(storage(), viewer(avery), page, false)).toEqual({ ok: true, value: true });
  expect(listingGrantsOf(storage().sql, { actor: avery })).toEqual([]);
  expect(listingGrantsOf(storage().sql, { actor: blake })[0]?.title).toBe(`Title of ${page}`);
});

test("the host-wide operations name only an artifact the acting admin can open", () => {
  const byDrew: Acting = {
    kind: "actor",
    actor: drew,
    source: { kind: "session", digest: sessionOf(drew) },
  };
  const title = `Title of ${page}`;
  const titles = (by: Acting) => {
    const grants = listHostListingGrants(storage(), by);
    return grants.ok ? grants.value.map((grant) => grant.title) : grants.error;
  };
  // Drew grants without learning the title, and the grant answers a member as Blake's would.
  const set = setHostListingGrant(storage(), page, byDrew, asks(page));
  expect(set.ok && set.value).toMatchObject({ artifact: page, title: null, grantedBy: drew });
  expect(listed(avery)).toEqual([alpha, both].toSorted());
  expect(titles(byDrew)).toEqual([null]);
  expect(titles(admin)).toEqual([title]);
  expect(titles({ kind: "operator" })).toEqual([null]);
  // Blake, once removed from the page, is told no more than Drew.
  member(blake, page, null);
  expect(titles(admin)).toEqual([null]);
  const again = setHostListingGrant(storage(), page, admin, asks(page));
  expect(again.ok && again.value.title).toBeNull();
  member(blake, page);
  expect(titles(admin)).toEqual([title]);
  const removed = removeHostListingGrant(storage(), page, byDrew);
  expect(removed.ok && removed.value).toMatchObject({ artifact: page, title: null });
  expect(setHostListingGrant(storage(), page, admin, asks(page))).toMatchObject({
    ok: true,
    value: { title },
  });
  const byBlake = removeHostListingGrant(storage(), page, admin);
  expect(byBlake.ok && byBlake.value.title).toBe(title);
});

test("an instance asks what its served base revision asks: allowable once served, inert after a move that changes the scope", () => {
  // The instance's own manifest declares no listing; its head (revision 1 throughout) is created,
  // then serves base revisions whose manifests ask for a scope.
  const instance = id("i");
  const s = storage();
  const served = (listing: string[] | null, move: number) => {
    heads.set(instance, listing);
    putArtifact(s.sql, instance, "Kitchen", Revision.parse(1), null, listing, null, null, move);
  };
  served(null, 0);
  member(avery, instance);
  member(blake, instance);
  const listedOn = (who: ActorId) => {
    const answer = listForPage(s, who, instance, reads(), asks(instance));
    return answer.ok
      ? answer.value.flatMap(({ rows }) => rows.map((row) => row.id)).toSorted()
      : answer.error;
  };
  expect(setHostListingGrant(s, instance, admin, asks(instance))).toEqual({
    ok: false,
    error: { error: "not-declared" },
  });
  // The first serve delivers the base revision's request under the same head.
  served(["project=Apollo"], 1);
  expect(listingAccess(s.sql, { artifact: instance, actor: avery }).declared).toEqual([
    "project=apollo",
  ]);
  expect(listedOn(avery)).toEqual({ error: "not-allowed" });
  allowListing(s, viewer(avery), instance, ["project=apollo"], false);
  expect(listedOn(avery)).toEqual([alpha, both].toSorted());
  // The grant is the instance's: the base's page is not allowed by it, nor this one by a grant there.
  expect(listForPage(s, avery, page, reads(), asks(page))).toEqual({
    ok: false,
    error: { error: "not-allowed" },
  });
  // A base move that widens the request leaves the grant inert, as a republish does.
  served([], 2);
  expect(listedOn(avery)).toEqual({ error: "not-allowed" });
  expect(setHostListingGrant(s, instance, admin, asks(instance))).toMatchObject({
    ok: true,
    value: { scope: [] },
  });
  expect(listedOn(blake)).toEqual([alpha, beta, both, other, page].toSorted());
  // Moving back to the first scope makes Avery's own grant answer again, without a new consent.
  served(["project=apollo"], 3);
  expect(listedOn(avery)).toEqual([alpha, both].toSorted());
});

test("between a head's new request and its delivery, the page is refused, never listed in the old scope", () => {
  allowListing(storage(), viewer(avery), page, ["project=apollo"], false);
  expect(setHostListingGrant(storage(), page, admin, asks(page)).ok).toBe(true);
  expect(listed(avery)).toEqual([alpha, both].toSorted());
  expect(listed(blake)).toEqual([alpha, both].toSorted());
  // A publish or base move committed on the artifact narrows, then drops, the request; the index
  // still holds project=apollo because the delivery has not run.
  for (const now of [["project=apollo", "!draft"], null]) {
    heads.set(page, now);
    expect(listed(avery)).toEqual({ error: "not-allowed" });
    expect(listed(blake)).toEqual({ error: "not-allowed" });
  }
  // A host-wide grant made in the window takes the head's request, not the index's stale copy.
  heads.set(page, []);
  expect(setHostListingGrant(storage(), page, admin, asks(page))).toMatchObject({
    ok: true,
    value: { scope: [] },
  });
  heads.set(page, null);
  expect(setHostListingGrant(storage(), page, admin, asks(page))).toEqual({
    ok: false,
    error: { error: "not-declared" },
  });
  // Once the head's request is back where the index is, the grants answer again.
  heads.set(page, ["project=Apollo"]);
  expect(listed(avery)).toEqual([alpha, both].toSorted());
});
