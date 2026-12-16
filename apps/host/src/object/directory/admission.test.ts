import { Database, type SQLQueryBindings } from "bun:sqlite";
import { beforeEach, expect, test } from "bun:test";
import { ActorId, AdmissionEntry } from "@bricole/protocol";
import { linkAccess, setHostRole } from "./actors";
import {
  admitEntry,
  admitInvited,
  admitsEmail,
  readAdmission,
  removeAdmission,
  setAdmissionMode,
} from "./admission";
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
import { bootstrap } from "./migrations/0015-bootstrap";
import { artifactUpdated } from "./migrations/0016-artifact-updated";
import { dropUsage } from "./migrations/0017-drop-usage";
import { artifactBase } from "./migrations/0018-artifact-base";
import { artifactServed } from "./migrations/0019-artifact-served";
import { admission } from "./migrations/0020-admission";
import type { Acting } from "./rpc";

// Who may ask for an email code is decided by these statements against the directory's rows, so
// they run on SQLite, the engine a Durable Object runs. The route that asks, and refuses before the
// identity Worker is called, is checked in edge/routes/email.test.ts and on the local Worker.

const email = "urn:bricole:better-auth";
const access = "https://fictional-team.cloudflareaccess.com";
let db: Database;
const actor = (letter: string) => ActorId.parse(`act_${letter.repeat(26)}`);
const avery = actor("a"); // an admin
const blake = actor("b"); // a creator
const sessionOf = (who: ActorId) => `digest-${who}`;
const as = (who: ActorId): Acting => ({
  kind: "actor",
  actor: who,
  source: { kind: "session", digest: sessionOf(who) },
});
const operator: Acting = { kind: "operator" };
const before0020 = [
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
  bootstrap,
  artifactUpdated,
  dropUsage,
  artifactBase,
  artifactServed,
];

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

function person(who: ActorId, role: "member" | "creator" | "admin", label: string): void {
  db.run("INSERT INTO actors (id, label, host_role, created_at) VALUES (?, ?, ?, ?)", [
    who,
    label,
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

function link(issuer: string, subject: string, who: ActorId): void {
  db.run("INSERT INTO access_links (issuer, subject, actor, linked_at) VALUES (?, ?, ?, ?)", [
    issuer,
    subject,
    who,
    "2026-11-20T08:00:00.000Z",
  ]);
}

const entry = (value: string) => AdmissionEntry.parse(value);
const admits = (address: string) => admitsEmail(storage(), email, address);

/** A host as it stood before 0020: an admin, so setup is closed, and two linked people. */
beforeEach(() => {
  db = new Database(":memory:");
  for (const migration of before0020) db.exec(migration);
  person(avery, "admin", "Avery.Fictional@Example.test");
  person(blake, "creator", "blake@example.test");
  link(email, "subject-avery", avery);
  link(access, "subject-blake", blake);
  db.run("INSERT INTO bootstrap (id, claimed_by, claimed_at) VALUES (1, NULL, ?)", [
    "2026-11-20T08:00:00.000Z",
  ]);
  db.exec(admission);
});

test("the migration starts every host invite-only with no entries", () => {
  expect(readAdmission(storage(), operator)).toEqual({
    ok: true,
    value: { mode: "invite", entries: [] },
  });
  expect(admits("stranger@example.test")).toBe(false);
});

test("the migration keeps each existing email sign-in able to ask for a code, and only those", () => {
  expect(admits("avery.fictional@example.test")).toBe(true);
  // blake signed in through Access: the email provider's gate knows nothing of that link.
  expect(admits("blake@example.test")).toBe(false);
  expect(admitsEmail(storage(), access, "blake@example.test")).toBe(false);
});

test("the migration copies no label that may be a cut address, or is not an address", () => {
  // signInLabel cut each label at 200 UTF-16 units, so a 212-character address left a label that
  // is not the address. It is not copied; neither is one that is not an address at all.
  const long = `${"l".repeat(200)}@example.test`;
  const near = `${"n".repeat(186)}@example.test`; // 199 characters: never cut
  db = new Database(":memory:");
  for (const migration of before0020) db.exec(migration);
  const rows: [string, string][] = [
    [long.slice(0, 200), "subject-long"],
    [near, "subject-near"],
    ["subject-without-email", "subject-none"],
    ["two@at@example.test", "subject-two"],
  ];
  rows.forEach(([label, subject], index) => {
    const who = actor(String.fromCharCode(0x6b + index));
    person(who, "member", label);
    link(email, subject, who);
  });
  person(avery, "admin", "avery@example.test");
  db.run("INSERT INTO bootstrap (id, claimed_by, claimed_at) VALUES (1, NULL, ?)", [
    "2026-11-20T08:00:00.000Z",
  ]);
  db.exec(admission);
  expect(db.query("SELECT subject, email FROM access_links ORDER BY subject").all()).toEqual([
    { subject: "subject-long", email: null },
    { subject: "subject-near", email: near },
    { subject: "subject-none", email: null },
    { subject: "subject-two", email: null },
  ]);
  expect(admits(long)).toBe(false);
  expect(admits(long.slice(0, 200))).toBe(false);
  expect(admits(near)).toBe(true);
});

test("an entry is an address the identity Worker would send to, or the domain of one", () => {
  expect(AdmissionEntry.safeParse(" Sam@Example.TEST ").data).toBe("sam@example.test");
  expect(AdmissionEntry.safeParse("@Example.test").data).toBe("@example.test");
  for (const refused of ["sam@example.c", "@example.c", "a/b@example.test", "@", "sam", "@@x.test"])
    expect(AdmissionEntry.safeParse(refused).success).toBe(false);
});

test("an admitted address or its @domain gets a code, and the domain admits no subdomain", () => {
  expect(admitEntry(storage(), entry("Sam@Example.test"), operator).ok).toBe(true);
  expect(admits("sam@example.test")).toBe(true);
  expect(admits("riley@example.test")).toBe(false);
  admitEntry(storage(), entry("@fictional.test"), as(avery));
  expect(admits("riley@fictional.test")).toBe(true);
  expect(admits("riley@mail.fictional.test")).toBe(false);
  expect(admits("riley@notfictional.test")).toBe(false);
});

test("open mode admits any address, and invite takes it back", () => {
  expect(setAdmissionMode(storage(), "open", as(avery))).toEqual({ ok: true, value: "open" });
  expect(admits("stranger@example.test")).toBe(true);
  setAdmissionMode(storage(), "invite", as(avery));
  expect(admits("stranger@example.test")).toBe(false);
});

test("a host that has never had an admin admits anyone, so its first admin can sign in", () => {
  db.run("DELETE FROM bootstrap");
  expect(admits("stranger@example.test")).toBe(true);
});

test("admitting an entry twice answers the first one unchanged", () => {
  const first = admitEntry(storage(), entry("sam@example.test"), as(avery));
  const again = admitEntry(storage(), entry("sam@example.test"), operator);
  if (!first.ok || !again.ok) throw new Error("an admin's admission was refused");
  expect(first.value.added).toBe(true);
  expect(first.value.entry.addedBy).toBe(avery);
  expect(again.value).toEqual({ entry: first.value.entry, added: false });
  const read = readAdmission(storage(), operator);
  expect(read.ok && read.value.entries).toEqual([first.value.entry]);
});

test("removing an entry refuses its address but not a person who has signed in by email", () => {
  admitEntry(storage(), entry("sam@example.test"), operator);
  admitEntry(storage(), entry("avery.fictional@example.test"), operator);
  expect(removeAdmission(storage(), entry("sam@example.test"), as(avery)).ok).toBe(true);
  expect(removeAdmission(storage(), entry("avery.fictional@example.test"), operator).ok).toBe(true);
  expect(admits("sam@example.test")).toBe(false);
  expect(admits("avery.fictional@example.test")).toBe(true);
  expect(removeAdmission(storage(), entry("sam@example.test"), operator)).toEqual({
    ok: false,
    error: { error: "not-found" },
  });
});

test("a creator may neither read nor change admission", () => {
  const refused = { ok: false, error: { error: "not-permitted" } } as const;
  expect(readAdmission(storage(), as(blake))).toEqual(refused);
  expect(setAdmissionMode(storage(), "open", as(blake))).toEqual(refused);
  expect(admitEntry(storage(), entry("sam@example.test"), as(blake))).toEqual(refused);
  expect(removeAdmission(storage(), entry("sam@example.test"), as(blake))).toEqual(refused);
  expect(admits("sam@example.test")).toBe(false);
});

test("a demoted admin is refused inside the write's transaction", () => {
  setHostRole(storage(), avery, "member", operator);
  expect(setAdmissionMode(storage(), "open", as(avery))).toEqual({
    ok: false,
    error: { error: "not-permitted" },
  });
});

test("an artifact invitation admits its address, keeping an earlier entry as it was", () => {
  admitInvited(storage(), "sam@example.test", blake);
  admitInvited(storage(), "sam@example.test", avery);
  expect(admits("sam@example.test")).toBe(true);
  const read = readAdmission(storage(), operator);
  expect(
    read.ok && read.value.entries.map((admitted) => [admitted.entry, admitted.addedBy]),
  ).toEqual([["sam@example.test", blake]]);
});

test("every email sign-in keeps its proven address on the link, new or returning", () => {
  const riley = linkAccess(
    storage(),
    email,
    "subject-riley",
    "riley@example.test",
    false,
    "riley@example.test",
  );
  expect(admits("riley@example.test")).toBe(true);
  // A link from before the migration whose label was not its address heals at its next sign-in.
  db.run("UPDATE access_links SET email = NULL WHERE subject = 'subject-avery'");
  expect(admits("avery.fictional@example.test")).toBe(false);
  linkAccess(storage(), email, "subject-avery", "ignored", false, "avery.fictional@example.test");
  expect(admits("avery.fictional@example.test")).toBe(true);
  expect(riley.hostRole).toBe("member");
});
