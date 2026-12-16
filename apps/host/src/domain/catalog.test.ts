import { expect, test } from "bun:test";
import { ActorId, ArtifactId, Revision, type ListedArtifact } from "@bricole/protocol";
import { decodeCursor, encodeCursor, readCursor, toPage } from "./catalog";

const art = (letter: string) => ArtifactId.parse(`art_${letter.repeat(26)}`);

const row = (letter: string, since: string, updated = since): ListedArtifact => ({
  id: art(letter),
  title: `Document ${letter}`,
  revision: Revision.parse(1),
  role: "owner",
  owners: [{ id: ActorId.parse(`act_${"a".repeat(26)}`), label: "Avery" }],
  since,
  updated,
  properties: {},
});

const c = row("c", "2026-11-20T10:00:00.000Z");
const b = row("b", "2026-11-20T09:00:00.000Z", "2026-11-21T09:00:00.000Z");
const a = row("a", "2026-11-20T09:00:00.000Z");
const created = { sort: "created", at: b.since, artifact: b.id } as const;
const updated = { sort: "updated", at: b.updated, artifact: b.id } as const;

test("a cursor round-trips its position and sort and needs no URL encoding", () => {
  expect(encodeCursor(created)).toBe(`${b.since}~${b.id}`);
  expect(decodeCursor(encodeCursor(created))).toEqual({ ok: true, value: created });
  expect(encodeCursor(updated)).toBe(`u~${b.updated}~${b.id}`);
  expect(decodeCursor(encodeCursor(updated))).toEqual({ ok: true, value: updated });
});

test("an unprefixed cursor decodes as created", () => {
  expect(decodeCursor(`${b.since}~${b.id}`)).toEqual({ ok: true, value: created });
});

test("a legacy skip cursor resumes after its position, ignoring the skip", () => {
  expect(decodeCursor(`${b.since}~${b.id}~3`)).toEqual({ ok: true, value: created });
  expect(decodeCursor(`${b.since}~${b.id}~10100`)).toEqual({ ok: true, value: created });
});

test("a skip cursor without a position starts at the newest row", () => {
  expect(decodeCursor("~~202")).toEqual({ ok: true, value: undefined });
});

test.each([
  "",
  "~",
  "~~",
  "~~0",
  "2026-11-20T09:00:00.000Z",
  `not-a-time~${art("a")}`,
  "2026-11-20T09:00:00.000Z~art_short",
  `2026-11-20T09:00:00.000Z~${art("a")}~extra`,
  `2026-11-20T09:00:00.000Z~${art("a")}~0`,
  `2026-11-20T09:00:00.000Z~${art("a")}~07`,
  `2026-11-20T09:00:00.000Z~${art("a")}~1~2`,
  "~~10101",
  "u",
  "u~~",
  `u~${b.updated}`,
  `u~not-a-time~${art("a")}`,
  `u~${b.updated}~${art("a")}~1`,
])("a cursor the host never issued is malformed: %p", (raw) => {
  expect(decodeCursor(raw)).toEqual({ ok: false, error: "malformed-cursor" });
});

test("a read one row past the page ends it with a cursor at its last row, not the one past it", () => {
  expect(toPage([c, b, a], 2)).toEqual({ artifacts: [c, b], nextCursor: encodeCursor(created) });
  expect(toPage([b, c, a], 2, "updated")).toEqual({
    artifacts: [b, c],
    nextCursor: encodeCursor({ sort: "updated", at: c.updated, artifact: c.id }),
  });
});

test("a read that fits the page is the last page", () => {
  expect(toPage([c, b], 2)).toEqual({ artifacts: [c, b], nextCursor: null });
  expect(toPage([], 2)).toEqual({ artifacts: [], nextCursor: null });
});

test("a cursor names its sort even without a position, a legacy one as created", () => {
  expect(readCursor("~~3")).toEqual({ ok: true, value: { sort: "created", after: undefined } });
  expect(readCursor(encodeCursor(updated))).toEqual({
    ok: true,
    value: { sort: "updated", after: updated },
  });
  expect(readCursor(`${b.since}~${b.id}`)).toEqual({
    ok: true,
    value: { sort: "created", after: created },
  });
  expect(readCursor("u~~")).toEqual({ ok: false, error: "malformed-cursor" });
});
