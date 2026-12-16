import { Database } from "bun:sqlite";
import { beforeEach, expect, test } from "bun:test";
import { recordCliClientStatement, selectCliClient, takeCliClientLease } from "./cli-client";
import { cliClient } from "./migrations/0021-cli-client";

// One request at a time creates the host's CLI client, under a lease the directory hands out, so
// these statements run on SQLite, the engine a Durable Object runs. Creating the client in the
// OAuth library's store is checked on the local Worker by the proof.

let db: Database;
const at = (second: number) => `2026-12-11T09:00:${String(second).padStart(2, "0")}.000Z`;
const row = () => db.query(selectCliClient).all();
/** Takes `lease` at `now`, a lease from before `staleBefore` being stale. */
const take = (lease: string, now: string, staleBefore: string) =>
  db.query(takeCliClientLease).run(lease, now, staleBefore);
const record = (clientId: string, now: string, lease: string) =>
  db.query(recordCliClientStatement).run(clientId, now, lease);

beforeEach(() => {
  db = new Database(":memory:");
  db.run(cliClient);
});

test("the first request takes the lease, and a second finds it held", () => {
  take("lease-a", at(0), at(0));
  take("lease-b", at(1), at(0));
  expect(row()).toEqual([{ lease: "lease-a", client_id: null }]);
});

test("a client is recorded under the lease held, and then nothing replaces it", () => {
  take("lease-a", at(0), at(0));
  record("client-a", at(1), "lease-a");
  expect(row()).toEqual([{ lease: null, client_id: "client-a" }]);
  take("lease-b", at(59), at(58));
  record("client-b", at(59), "lease-b");
  expect(row()).toEqual([{ lease: null, client_id: "client-a" }]);
});

test("a stale lease is taken over, and the interrupted request can no longer record", () => {
  take("lease-a", at(0), at(0));
  take("lease-b", at(2), at(1));
  expect(row()).toEqual([{ lease: "lease-b", client_id: null }]);
  record("client-a", at(3), "lease-a");
  expect(row()).toEqual([{ lease: "lease-b", client_id: null }]);
  record("client-b", at(3), "lease-b");
  expect(row()).toEqual([{ lease: null, client_id: "client-b" }]);
});

test("the table holds one row, either leased or recorded", () => {
  expect(() =>
    db.run("INSERT INTO cli_client (id, lease, leased_at) VALUES (2, 'x', ?)", [at(0)]),
  ).toThrow();
  expect(() =>
    db.run(
      "INSERT INTO cli_client (id, client_id, recorded_at, lease, leased_at) VALUES (1, 'c', ?, 'x', ?)",
      [at(0), at(0)],
    ),
  ).toThrow();
  expect(() => db.run("INSERT INTO cli_client (id) VALUES (1)")).toThrow();
});
