import { Database } from "bun:sqlite";
import { beforeEach, expect, test } from "bun:test";
import { artifactSessionActor, redeemableTicket } from "./credential-read";
import { directory } from "./migrations/0001-directory";
import { actorDisabled } from "./migrations/0005-actor-disabled";
import { hostRoles } from "./migrations/0009-host-roles";

// Which entry tickets may be spent and which artifact cookies still authenticate is decided in
// these statements' SQL, so they run on SQLite, the engine a Durable Object runs. The handover
// itself, ticket to cookie to 303, is checked on the local Worker.

let db: Database;
const now = "2026-11-23T10:00:00.000Z";
const later = "2026-11-23T10:00:30.000Z";
const past = "2026-11-23T09:00:00.000Z";
const tomorrow = "2026-11-24T10:00:00.000Z";

beforeEach(() => {
  db = new Database(":memory:");
  db.run(directory);
  db.run(actorDisabled);
  db.run(hostRoles);
  for (const id of ["act_avery", "act_blake"])
    db.run("INSERT INTO actors (id, label, host_role, created_at) VALUES (?, ?, 'member', ?)", [
      id,
      id,
      past,
    ]);
  db.run("INSERT INTO sessions (digest, actor, created_at, expires_at) VALUES (?, ?, ?, ?)", [
    "s1",
    "act_avery",
    past,
    tomorrow,
  ]);
});

const ticket = (
  digest: string,
  artifact: string,
  expiresAt: string,
  usedAt: string | null = null,
) =>
  db.run(
    "INSERT INTO entry_tickets (digest, actor, artifact, session, expires_at, used_at) VALUES (?, 'act_avery', ?, 's1', ?, ?)",
    [digest, artifact, expiresAt, usedAt],
  );

const redeemable = (digest: string, artifact: string, at = now) =>
  db.query(redeemableTicket).all(digest, artifact, at, at);

test("a ticket is spent once, on its own artifact, within its minute, while its session lives", () => {
  ticket("t1", "art_x", later);
  expect(redeemable("t1", "art_x")).toEqual([{ actor: "act_avery", session: "s1" }]);
  expect(redeemable("t1", "art_y")).toEqual([]);
  expect(redeemable("t1", "art_x", later)).toEqual([]);
  ticket("t2", "art_x", later, now);
  expect(redeemable("t2", "art_x")).toEqual([]);
  ticket("t3", "art_x", later);
  db.run("UPDATE sessions SET expires_at = ? WHERE digest = 's1'", [now]);
  expect(redeemable("t3", "art_x")).toEqual([]);
});

const artifactSession = (digest: string, artifact: string, expiresAt: string) =>
  db.run(
    "INSERT INTO artifact_sessions (digest, actor, artifact, session, created_at, expires_at) VALUES (?, 'act_avery', ?, 's1', ?, ?)",
    [digest, artifact, past, expiresAt],
  );

const cookieActor = (digest: string, artifact: string, at = now) =>
  db.query(artifactSessionActor).all(digest, artifact, at, at);

test("an artifact cookie authenticates on its own artifact only, and ends with its parent session", () => {
  artifactSession("c1", "art_x", tomorrow);
  expect(cookieActor("c1", "art_x")).toEqual([
    { id: "act_avery", label: "act_avery", host_role: "member", expires_at: tomorrow },
  ]);
  expect(cookieActor("c1", "art_y")).toEqual([]);
  expect(cookieActor("c1", "art_x", tomorrow)).toEqual([]);
  db.run("DELETE FROM sessions WHERE digest = 's1'");
  expect(cookieActor("c1", "art_x")).toEqual([]);
});

test("a session that a different actor's cookie names does not keep it alive", () => {
  db.run(
    "INSERT INTO artifact_sessions (digest, actor, artifact, session, created_at, expires_at) VALUES ('c2', 'act_blake', 'art_x', 's1', ?, ?)",
    [past, tomorrow],
  );
  expect(cookieActor("c2", "art_x")).toEqual([]);
});
