import { Database } from "bun:sqlite";
import { beforeEach, expect, test } from "bun:test";
import { ActorId, ArtifactId, Revision, PropertyDefinition, type Digest } from "@bricole/protocol";
import { listProperties } from "./properties";
import { listingQuery, propertyFilters, selectListing } from "./listing-read";
import {
  advancePropertiesVersion,
  clearProperties,
  putArtifact,
  putMembership,
  putProperties,
  upsertArtifact,
  upsertMembership,
} from "./listing-write";
import { directory } from "./migrations/0001-directory";
import { properties } from "./migrations/0012-properties";
import { artifactPreviews } from "./migrations/0010-artifact-previews";
import { listingGrants } from "./migrations/0014-listing-grants";
import { artifactUpdated } from "./migrations/0016-artifact-updated";
import { artifactBase } from "./migrations/0018-artifact-base";
import { artifactServed } from "./migrations/0019-artifact-served";

// The listing index's ordering, sequence and display rules live in its SQL, so these run the
// directory's migrations and the statements the directory object sends on SQLite, the engine a
// Durable Object runs. Delivery itself, and the HTTP answers built from these rows, are checked on
// the local Worker.

let db: Database;

beforeEach(() => {
  db = new Database(":memory:");
  db.run(directory);
  db.run(artifactPreviews);
  db.run(properties);
  db.run(listingGrants);
  db.run(artifactUpdated);
  db.run(artifactBase);
  db.run(artifactServed);
  for (const [id, label] of [
    ["act_a", "Avery"],
    ["act_b", "Blake"],
    ["act_c", "Casey"],
  ] as const)
    db.query("INSERT INTO actors (id, label, can_create, created_at) VALUES (?, ?, 1, ?)").run(
      id,
      label,
      "2026-11-20T08:00:00.000Z",
    );
});

const member = (actor: string, artifact: string, role: string | null, since: string, seq: number) =>
  db.query(upsertMembership).run(actor, artifact, role, since, seq);

const show = (
  artifact: string,
  title: string,
  revision: number,
  preview: string | null = null,
  updated: string | null = null,
) => db.query(upsertArtifact).run(artifact, title, revision, preview, null, updated, null);

type Row = { id: string; title: string; revision: number; role: string; owners: string };

const page = (actor: string, relation: string, limit: number, after?: [string, string]) =>
  db
    .query<Row & { since: string }, (string | number)[]>(listingQuery(after !== undefined))
    .all(actor, relation, ...(after ?? []), limit);

const ids = (actor: string, relation: string, limit = 10, after?: [string, string]) =>
  page(actor, relation, limit, after).map((row) => row.id);

/** An artifact owned by `owner` since `since`, delivered as create does: display and owner row. */
function created(artifact: string, owner: string, since: string, title = artifact) {
  show(artifact, title, 1);
  member(owner, artifact, "owner", since, 1);
}

test("an older membership update applied after a newer one changes nothing, and neither does a replay", () => {
  created("art_1", "act_a", "2026-11-20T08:00:00.000Z");
  member("act_b", "art_1", "viewer", "2026-11-20T09:00:00.000Z", 2);
  member("act_b", "art_1", "contributor", "2026-11-20T09:00:00.000Z", 3);
  member("act_b", "art_1", "viewer", "2026-11-20T09:00:00.000Z", 2);
  member("act_b", "art_1", "editor", "2026-11-20T09:00:00.000Z", 3);
  expect(page("act_b", "shared", 10)).toMatchObject([{ id: "art_1", role: "contributor" }]);
});

test("a role change keeps the row's since, so its place in the listing", () => {
  created("art_1", "act_a", "2026-11-20T08:00:00.000Z");
  created("art_2", "act_a", "2026-11-20T08:00:00.000Z");
  member("act_b", "art_1", "viewer", "2026-11-20T09:00:00.000Z", 2);
  member("act_b", "art_2", "viewer", "2026-11-20T10:00:00.000Z", 2);
  member("act_b", "art_1", "contributor", "2026-11-20T11:00:00.000Z", 3);
  expect(page("act_b", "shared", 10)).toMatchObject([
    { id: "art_2", since: "2026-11-20T10:00:00.000Z" },
    { id: "art_1", since: "2026-11-20T09:00:00.000Z", role: "contributor" },
  ]);
});

test("a publish is one display write that retitles the row for every member", () => {
  created("art_1", "act_a", "2026-11-20T08:00:00.000Z", "Week of Nov 23");
  member("act_b", "art_1", "viewer", "2026-11-20T09:00:00.000Z", 2);
  member("act_c", "art_1", "contributor", "2026-11-20T09:30:00.000Z", 3);
  show("art_1", "Week of Nov 23 (revised)", 2);
  for (const [actor, relation] of [
    ["act_a", "owned"],
    ["act_b", "shared"],
    ["act_c", "shared"],
  ] as const)
    expect(page(actor, relation, 10)).toMatchObject([
      {
        id: "art_1",
        title: "Week of Nov 23 (revised)",
        revision: 2,
        owners: JSON.stringify([{ id: "act_a", label: "Avery" }]),
      },
    ]);
});

test("an older or repeated display update changes nothing", () => {
  created("art_1", "act_a", "2026-11-20T08:00:00.000Z", "First");
  show("art_1", "Third", 3);
  show("art_1", "Second", 2);
  show("art_1", "Third, replayed", 3);
  expect(page("act_a", "owned", 10)).toMatchObject([{ title: "Third", revision: 3 }]);
});

test("listing is newest since first, ties by artifact ID descending, split by current role", () => {
  created("art_1", "act_a", "2026-11-20T09:00:00.000Z");
  created("art_3", "act_a", "2026-11-20T10:00:00.000Z");
  created("art_2", "act_a", "2026-11-20T10:00:00.000Z");
  created("art_4", "act_b", "2026-11-20T11:00:00.000Z");
  member("act_a", "art_4", "contributor", "2026-11-20T12:00:00.000Z", 2);
  expect(ids("act_a", "owned")).toEqual(["art_3", "art_2", "art_1"]);
  expect(page("act_a", "shared", 10)).toMatchObject([
    { id: "art_4", role: "contributor", owners: JSON.stringify([{ id: "act_b", label: "Blake" }]) },
  ]);
  expect(ids("act_b", "owned")).toEqual(["art_4"]);
});

test("a position continues after itself, through a tie", () => {
  created("art_1", "act_a", "2026-11-20T09:00:00.000Z");
  created("art_3", "act_a", "2026-11-20T10:00:00.000Z");
  created("art_2", "act_a", "2026-11-20T10:00:00.000Z");
  expect(ids("act_a", "owned", 1)).toEqual(["art_3"]);
  expect(ids("act_a", "owned", 1, ["2026-11-20T10:00:00.000Z", "art_3"])).toEqual(["art_2"]);
  expect(ids("act_a", "owned", 5, ["2026-11-20T10:00:00.000Z", "art_2"])).toEqual(["art_1"]);
  expect(ids("act_a", "owned", 5, ["2026-11-20T09:00:00.000Z", "art_1"])).toEqual([]);
});

test("an actor with no membership on an artifact sees nothing of it", () => {
  created("art_1", "act_a", "2026-11-20T09:00:00.000Z");
  member("act_b", "art_1", "viewer", "2026-11-20T10:00:00.000Z", 2);
  expect(ids("act_c", "owned")).toEqual([]);
  expect(ids("act_c", "shared")).toEqual([]);
});

test("a membership is not listed until its artifact's display row arrives", () => {
  member("act_b", "art_1", "viewer", "2026-11-20T10:00:00.000Z", 2);
  expect(ids("act_b", "shared")).toEqual([]);
  show("art_1", "Pantry list", 1);
  expect(ids("act_b", "shared")).toEqual(["art_1"]);
});

test("a removal hides the row, and a delayed older addition cannot bring it back", () => {
  created("art_1", "act_a", "2026-11-20T09:00:00.000Z");
  member("act_b", "art_1", null, "2026-11-20T11:00:00.000Z", 3);
  member("act_b", "art_1", "viewer", "2026-11-20T10:00:00.000Z", 2);
  expect(ids("act_b", "shared")).toEqual([]);
  expect(ids("act_b", "owned")).toEqual([]);
});

test("a grant after a removal lists the row again", () => {
  created("art_1", "act_a", "2026-11-20T09:00:00.000Z");
  member("act_b", "art_1", "viewer", "2026-11-20T10:00:00.000Z", 2);
  member("act_b", "art_1", null, "2026-11-20T11:00:00.000Z", 3);
  member("act_b", "art_1", "contributor", "2026-11-20T10:00:00.000Z", 4);
  expect(page("act_b", "shared", 10)).toMatchObject([
    { id: "art_1", role: "contributor", since: "2026-11-20T10:00:00.000Z" },
  ]);
});

test("a removal older than the update a row reflects leaves it listed, so removeMembership refuses it", () => {
  created("art_1", "act_a", "2026-11-20T09:00:00.000Z");
  member("act_b", "art_1", "viewer", "2026-11-20T10:00:00.000Z", 3);
  member("act_b", "art_1", null, "2026-11-20T11:00:00.000Z", 2);
  expect(ids("act_b", "shared")).toEqual(["art_1"]);
});

const owners = (actor: string, relation: string) =>
  JSON.parse(page(actor, relation, 10)[0]?.owners ?? "[]");

test("an artifact may have several owners, listed oldest first, and a removed owner leaves the list", () => {
  created("art_1", "act_a", "2026-11-20T09:00:00.000Z");
  member("act_b", "art_1", "owner", "2026-11-20T10:00:00.000Z", 2);
  member("act_c", "art_1", "viewer", "2026-11-20T11:00:00.000Z", 3);
  expect(owners("act_c", "shared")).toEqual([
    { id: "act_a", label: "Avery" },
    { id: "act_b", label: "Blake" },
  ]);
  expect(ids("act_b", "owned")).toEqual(["art_1"]);
  member("act_a", "art_1", null, "2026-11-20T12:00:00.000Z", 4);
  expect(owners("act_c", "shared")).toEqual([{ id: "act_b", label: "Blake" }]);
});

test("owners are listed in the order they became owners, not the order they joined", () => {
  created("art_1", "act_a", "2026-11-20T09:00:00.000Z");
  member("act_c", "art_1", "viewer", "2026-11-20T10:00:00.000Z", 2);
  member("act_b", "art_1", "owner", "2026-11-20T11:00:00.000Z", 3);
  member("act_c", "art_1", "owner", "2026-11-20T10:00:00.000Z", 4);
  expect(owners("act_b", "owned")).toEqual([
    { id: "act_a", label: "Avery" },
    { id: "act_b", label: "Blake" },
    { id: "act_c", label: "Casey" },
  ]);
});

test("title search filters before paging and drops a revoked match", () => {
  const time = "2026-11-20T09:00:00.000Z";
  created("art_1", "act_b", time, "50% Ready");
  created("art_2", "act_a", time, "50% Open");
  created("art_3", "act_a", time, "Unrelated");
  member("act_a", "art_1", "viewer", time, 2);

  const first = db.query<Row, [string, string, number]>(listingQuery(false, true));
  expect(first.get("act_a", "50%", 1)?.id).toBe("art_2");
  const next = db.query<Row, [string, string, string, string, number]>(listingQuery(true, true));
  expect(next.get("act_a", "%", time, "art_2", 1)?.id).toBe("art_1");
  member("act_a", "art_1", null, time, 3);
  expect(first.get("act_a", "ready", 1)).toBeNull();
  expect(first.get("act_b", "READY", 1)?.id).toBe("art_1");
});

const preview = () =>
  db.query<{ preview: string | null }, []>("SELECT preview FROM artifacts").get()?.preview;

test("the preview follows the head: a newer revision sets or clears it, an older one changes nothing", () => {
  created("art_1", "act_a", "2026-11-20T08:00:00.000Z");
  expect(preview()).toBeNull();
  show("art_1", "art_1", 2, "sha256:aa");
  expect(preview()).toBe("sha256:aa");
  show("art_1", "art_1", 2, "sha256:aa");
  expect(preview()).toBe("sha256:aa");
  show("art_1", "art_1", 3, null);
  expect(preview()).toBeNull();
  show("art_1", "art_1", 2, "sha256:aa");
  expect(preview()).toBeNull();
  expect(page("act_a", "owned", 10)).toMatchObject([{ id: "art_1", revision: 3, preview: null }]);
});

test("property filters combine values and keys before pagination and respect memberships", () => {
  const since = "2026-11-20T08:00:00.000Z";
  for (const id of ["art_1", "art_2", "art_3"]) created(id, "act_a", since);
  member("act_b", "art_1", "viewer", since, 2);
  member("act_b", "art_2", "viewer", since, 2);
  member("act_b", "art_2", null, since, 3);
  const index = db.query("INSERT INTO artifact_properties VALUES (?,?,?,?)");
  index.run("art_1", "tags", "Café", "café");
  index.run("art_1", "status", "done", "done");
  index.run("art_2", "tags", "Café", "café");
  index.run("art_3", "tags", "Other", "other");
  const filtered = (actor: string, relation: string, filters: string[]) => {
    const { clauses, args } = propertyFilters(filters);
    return db
      .query<Row, (string | number)[]>(listingQuery(false, false, clauses))
      .all(actor, relation, ...args, 10)
      .map((row) => row.id);
  };
  expect(filtered("act_a", "owned", ["tags=CAFÉ", "tags=other", "status=done"])).toEqual(["art_1"]);
  expect(filtered("act_a", "owned", ["tags", "!status"])).toEqual(["art_3", "art_2"]);
  expect(filtered("act_b", "shared", ["tags"])).toEqual(["art_1"]);
});
test("property counter orders independently of head and delete cleanup removes indexed values", () => {
  created("art_1", "act_a", "2026-11-20T08:00:00.000Z");
  const advance = db.query(advancePropertiesVersion);
  expect(advance.all(2, "art_1", 2)).toHaveLength(1);
  expect(advance.all(1, "art_1", 1)).toHaveLength(0);
  show("art_1", "new head", 2);
  expect(advance.all(2, "art_1", 2)).toHaveLength(0);
  expect(advance.all(3, "art_1", 3)).toHaveLength(1);
  db.query("INSERT INTO artifact_properties VALUES (?,?,?,?)").run("art_1", "tags", "One", "one");
  db.query(clearProperties).run("art_1");
  expect(db.query("SELECT * FROM artifact_properties").all()).toEqual([]);
});

// Execute the directory's actual SQLite statements against its migrated schema.
function sql(): SqlStorage {
  return {
    exec(query: string, ...bindings: (string | number | null)[]) {
      const rows = db.query(query).all(...bindings);
      return { next: () => rows[Symbol.iterator]().next(), toArray: () => rows };
    },
  } as unknown as SqlStorage;
}

test("a delivery without property fields preserves existing properties and their order", () => {
  const id = ArtifactId.parse("art_" + "a".repeat(26));
  created(id, "act_a", "2026-11-20T08:00:00.000Z");
  const display = { id, title: "Initial", revision: Revision.parse(1) };
  putProperties(sql(), {
    ...display,
    propertiesVersion: 1,
    properties: { tags: ["Zebra", "Apple"] },
  });
  const before = db.query("SELECT * FROM artifact_properties ORDER BY rowid").all();
  putProperties(sql(), display);
  expect(db.query("SELECT * FROM artifact_properties ORDER BY rowid").all()).toEqual(before);
  expect(db.query("SELECT properties_version FROM artifacts").get()).toEqual({
    properties_version: 1,
  });
  expect(page("act_a", "owned", 10)).toMatchObject([{ properties: '{"tags":["Zebra","Apple"]}' }]);
});

test("values in use exclude tombstoned memberships and other actors' artifacts", () => {
  const actor = ActorId.parse("act_" + "a".repeat(26));
  const since = "2026-11-20T08:00:00.000Z";
  created("art_1", actor, since);
  created("art_2", "act_b", since);
  created("art_3", "act_c", since);
  member(actor, "art_2", "viewer", since, 2);
  member(actor, "art_2", null, since, 3);
  const def = PropertyDefinition.parse({ key: "tags", name: "Tags", cardinality: "many" });
  db.query("INSERT INTO property_definitions VALUES (?,?,?,?)").run(
    "tags",
    JSON.stringify(def),
    actor,
    since,
  );
  const index = db.query("INSERT INTO artifact_properties VALUES (?,?,?,?)");
  index.run("art_1", "tags", "Visible", "visible");
  index.run("art_2", "tags", "Removed", "removed");
  index.run("art_3", "tags", "Other", "other");
  expect(listProperties(sql(), actor).valuesInUse).toEqual({ tags: ["Visible"] });
});

const byUpdated = (actor: string, relation: string, limit = 10, after?: [string, string]) =>
  db
    .query<Row & { since: string; updated: string }, (string | number)[]>(
      listingQuery(after !== undefined, false, "", "updated"),
    )
    .all(actor, relation, ...(after ?? []), limit);

const updatedOf = (artifact: string) =>
  db
    .query<{ updated_at: string }, [string]>("SELECT updated_at FROM artifacts WHERE id = ?")
    .get(artifact)?.updated_at;

/** An artifact created by `owner` at `at` and published then, as create delivers it. */
function published(artifact: string, owner: string, at: string) {
  show(artifact, artifact, 1, null, at);
  member(owner, artifact, "owner", at, 1);
}

test("sorted by updated, a republished artifact comes first, while created keeps creation order", () => {
  published("art_1", "act_a", "2026-11-20T08:00:00.000Z");
  published("art_2", "act_a", "2026-11-20T09:00:00.000Z");
  member("act_b", "art_1", "viewer", "2026-11-20T09:30:00.000Z", 2);
  member("act_b", "art_2", "viewer", "2026-11-20T09:45:00.000Z", 2);
  show("art_1", "art_1, revised", 2, null, "2026-11-20T10:00:00.000Z");
  expect(byUpdated("act_a", "owned")).toMatchObject([
    { id: "art_1", updated: "2026-11-20T10:00:00.000Z", since: "2026-11-20T08:00:00.000Z" },
    { id: "art_2", updated: "2026-11-20T09:00:00.000Z" },
  ]);
  expect(ids("act_a", "owned")).toEqual(["art_2", "art_1"]);
  expect(byUpdated("act_b", "shared").map((row) => row.id)).toEqual(["art_1", "art_2"]);
  expect(ids("act_b", "shared")).toEqual(["art_2", "art_1"]);
});

const updatedIds = (limit: number, position?: [string, string]) =>
  byUpdated("act_a", "owned", limit, position).map((row) => row.id);

test("an updated position continues after itself, through a tie", () => {
  const at = "2026-11-20T10:00:00.000Z";
  published("art_1", "act_a", "2026-11-20T09:00:00.000Z");
  published("art_3", "act_a", at);
  published("art_2", "act_a", at);
  expect(updatedIds(1)).toEqual(["art_3"]);
  expect(updatedIds(1, [at, "art_3"])).toEqual(["art_2"]);
  expect(updatedIds(5, [at, "art_2"])).toEqual(["art_1"]);
  expect(updatedIds(5, ["2026-11-20T09:00:00.000Z", "art_1"])).toEqual([]);
});

test("updated follows the head forward only: an older, repeated or timeless delivery keeps it", () => {
  published("art_1", "act_a", "2026-11-20T08:00:00.000Z");
  show("art_1", "Third", 3, null, "2026-11-20T11:00:00.000Z");
  show("art_1", "Second", 2, null, "2026-11-20T10:00:00.000Z");
  expect(updatedOf("art_1")).toBe("2026-11-20T11:00:00.000Z");
  // An object from before the field sends a newer head without a time: the row keeps its own.
  show("art_1", "Fourth", 4);
  expect(updatedOf("art_1")).toBe("2026-11-20T11:00:00.000Z");
  // A newer head never moves the time backwards.
  show("art_1", "Fifth", 5, null, "2026-11-20T09:00:00.000Z");
  expect(updatedOf("art_1")).toBe("2026-11-20T11:00:00.000Z");
});

test("a first delivery without a time starts at a lower bound a resend can still advance", () => {
  const s = sql();
  const artifact = "art_1" as ArtifactId;
  // Published at 10:00 by an object from before `updated`, delivered later: the owner's since
  // stands in, never the delivery's time, so the real 10:00 can still correct it.
  putMembership(s, artifact, "act_a" as ActorId, "owner", "2026-11-20T09:00:00.000Z", 1);
  putArtifact(s, artifact, "Pantry list", 1 as Revision, null, null, null);
  expect(updatedOf("art_1")).toBe("2026-11-20T09:00:00.000Z");
  putArtifact(s, artifact, "Pantry list", 1 as Revision, null, null, "2026-11-20T10:00:00.000Z");
  expect(updatedOf("art_1")).toBe("2026-11-20T10:00:00.000Z");
  // With no membership yet, the floor is the epoch, still below any real time.
  putArtifact(s, "art_2" as ArtifactId, "Orphan", 1 as Revision, null, null, null);
  expect(updatedOf("art_2")).toBe("1970-01-01T00:00:00.000Z");
});

test("a resend of the same head corrects a floor forward, never backwards", () => {
  const s = sql();
  created("art_1", "act_a", "2026-11-20T08:00:00.000Z");
  db.run("UPDATE artifacts SET updated_at = '2026-11-20T08:00:00.000Z'");
  const resend = (revision: number, updated: string | null) =>
    putArtifact(s, "art_1" as never, "art_1", revision as never, null, null, updated);
  resend(1, "2026-11-21T08:00:00.000Z");
  expect(updatedOf("art_1")).toBe("2026-11-21T08:00:00.000Z");
  resend(1, "2026-11-20T12:00:00.000Z");
  expect(updatedOf("art_1")).toBe("2026-11-21T08:00:00.000Z");
  resend(1, null);
  expect(updatedOf("art_1")).toBe("2026-11-21T08:00:00.000Z");
  show("art_1", "art_1", 2, null, "2026-11-22T08:00:00.000Z");
  // A delayed resend of the older head changes nothing.
  resend(1, "2026-11-23T08:00:00.000Z");
  expect(updatedOf("art_1")).toBe("2026-11-22T08:00:00.000Z");
});

test("the migration starts each existing row at its earliest owner, or any member once the owners are removed", () => {
  const old = new Database(":memory:");
  for (const migration of [directory, artifactPreviews, properties, listingGrants])
    old.run(migration);
  const insert = old.query("INSERT INTO artifacts (id, title, revision) VALUES (?, ?, 2)");
  const join = old.query(
    "INSERT INTO memberships (actor, artifact, role, since, seq) VALUES (?, ?, ?, ?, ?)",
  );
  for (const id of ["art_1", "art_2", "art_3"]) insert.run(id, id);
  join.run("act_a", "art_1", "owner", "2026-11-20T08:00:00.000Z", 1);
  join.run("act_b", "art_1", "viewer", "2026-11-20T07:00:00.000Z", 2);
  join.run("act_a", "art_2", null, "2026-11-20T09:00:00.000Z", 3);
  old.run(artifactUpdated);
  expect(old.query("SELECT id, updated_at FROM artifacts ORDER BY id").all()).toEqual([
    { id: "art_1", updated_at: "2026-11-20T08:00:00.000Z" },
    { id: "art_2", updated_at: "2026-11-20T09:00:00.000Z" },
    { id: "art_3", updated_at: "1970-01-01T00:00:00.000Z" },
  ]);
});

test("a position of one sort never pages a listing of the other", () => {
  published("art_1", "act_a", "2026-11-20T08:00:00.000Z");
  const actor = "act_a" as ActorId;
  const artifact = "art_1" as ArtifactId;
  const at = "2026-11-20T08:00:00.000Z";
  expect(() =>
    selectListing(sql(), actor, "owned", "updated", { sort: "created", at, artifact }, 10),
  ).toThrow("a created position cannot page a updated listing");
  expect(
    selectListing(sql(), actor, "owned", "updated", { sort: "updated", at, artifact }, 10),
  ).toEqual([]);
});

test("a base narrows the listing to its instances the actor holds, and a newer head moves the row", () => {
  const s = sql();
  const since = "2026-11-20T08:00:00.000Z";
  const base = "art_base" as ArtifactId;
  for (const id of ["art_1", "art_2", "art_3"]) created(id, "act_a", since);
  created("art_4", "act_c", since);
  putArtifact(s, "art_1" as ArtifactId, "Kitchen", 2 as Revision, null, null, since, base);
  putArtifact(s, "art_2" as ArtifactId, "Garage", 2 as Revision, null, null, since, base);
  putArtifact(s, "art_4" as ArtifactId, "Not shared", 2 as Revision, null, null, since, base);
  const instances = (actor: string) =>
    selectListing(s, actor as ActorId, "owned", "created", undefined, 10, { base }).map((row) => [
      row["id"],
      row["base"],
    ]);
  expect(instances("act_a")).toEqual([
    ["art_2", base],
    ["art_1", base],
  ]);
  // Another actor's instance of the same base is never listed.
  expect(instances("act_c")).toEqual([["art_4", base]]);
  // A newer head that runs its own app leaves the base's listing; an older one changes nothing.
  putArtifact(s, "art_2" as ArtifactId, "Garage", 3 as Revision, null, null, since, null);
  putArtifact(s, "art_1" as ArtifactId, "Kitchen", 1 as Revision, null, null, since, null);
  expect(instances("act_a")).toEqual([["art_1", base]]);
  // Combined with a property filter, both must hold.
  db.query("INSERT INTO artifact_properties VALUES (?,?,?,?)").run("art_3", "tags", "x", "x");
  expect(
    selectListing(s, "act_a" as ActorId, "owned", "created", undefined, 10, {
      base,
      property: ["tags"],
    }),
  ).toEqual([]);
});

/** The display columns of art_1 that follow its served base revision. */
const servedRow = () =>
  db
    .query<{ preview: string | null; listing: string | null; served: number }, []>(
      "SELECT preview, listing, served FROM artifacts WHERE id = 'art_1'",
    )
    .get();

test("an instance's row follows its base moves under one head: a later move replaces preview and listing, an earlier or repeated one changes nothing", () => {
  const since = "2026-11-20T08:00:00.000Z";
  const base = "art_base" as ArtifactId;
  /** Head `revision` delivered as of base move `served`, serving `preview` and asking `listing`. */
  const deliver = (
    revision: number,
    served: number,
    cover: string | null,
    listing: string[] | null,
  ) =>
    putArtifact(
      sql(),
      "art_1" as ArtifactId,
      "Kitchen",
      revision as Revision,
      cover as Digest | null,
      listing,
      since,
      base,
      served,
    );
  member("act_a", "art_1", "owner", since, 1);
  // Created, no base revision served yet: no listing request, the cover a create copied.
  deliver(1, 0, "sha256:aa", null);
  expect(servedRow()).toEqual({ preview: "sha256:aa", listing: null, served: 0 });
  // The first serve (move 1) brings the base revision's listing request.
  deliver(1, 1, "sha256:aa", []);
  expect(servedRow()).toEqual({ preview: "sha256:aa", listing: "[]", served: 1 });
  // A release moves the follower (move 2) onto another cover and scope.
  deliver(1, 2, "sha256:bb", ["project=Apollo"]);
  expect(servedRow()).toEqual({ preview: "sha256:bb", listing: '["project=apollo"]', served: 2 });
  // A delayed delivery of move 1, or move 2 again, changes nothing.
  deliver(1, 1, "sha256:aa", []);
  deliver(1, 2, "sha256:cc", []);
  expect(servedRow()).toEqual({ preview: "sha256:bb", listing: '["project=apollo"]', served: 2 });
  // An older head with a later move is still older: the revision guard comes first.
  deliver(2, 3, "sha256:bb", ["project=Apollo"]);
  deliver(1, 4, null, null);
  expect(servedRow()).toEqual({ preview: "sha256:bb", listing: '["project=apollo"]', served: 3 });
});
