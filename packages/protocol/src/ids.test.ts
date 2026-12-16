import { expect, test } from "bun:test";
import {
  ActorId,
  AgentToken,
  CommentId,
  ConnectionId,
  Digest,
  EntityKey,
  formatId,
  parseArtifactId,
  parseRevisionEtag,
  Revision,
  revisionEtag,
  TokenId,
} from "./ids";

const suffix = "abcdefghijklmnopqrstuvwxyz";

test("accepts the documented art_ form", () => {
  const parsed = parseArtifactId(`art_${suffix}`);
  expect(parsed.ok).toBe(true);
  expect(parsed.ok && String(parsed.value)).toBe(`art_${suffix}`);
});

test.each([
  "42",
  "art_42",
  "art_",
  `art_${suffix}a`,
  `art_${suffix.slice(1)}`,
  `ART_${suffix}`,
  `art_${suffix.toUpperCase()}`,
  `art_${"0".repeat(26)}`,
  `art_${"8".repeat(26)}`,
  `act_${suffix}`,
  `art_${suffix.slice(1)}/`,
])("rejects artifact ID %p", (raw) => {
  expect(parseArtifactId(raw)).toEqual({ ok: false, error: "malformed-artifact-id" });
});

test("actor and comment IDs take their own prefix", () => {
  expect(ActorId.safeParse(`act_${suffix}`).success).toBe(true);
  expect(ActorId.safeParse(`cmt_${suffix}`).success).toBe(false);
  expect(CommentId.safeParse(`cmt_${"234567".repeat(4)}ab`).success).toBe(true);
  expect(CommentId.safeParse(`art_${suffix}`).success).toBe(false);
  expect(TokenId.safeParse(`tok_${suffix}`).success).toBe(true);
  expect(TokenId.safeParse(`act_${suffix}`).success).toBe(false);
  expect(TokenId.safeParse(`tok_${suffix.slice(1)}`).success).toBe(false);
});

test("formatId maps 26 random bytes onto the base32 alphabet", () => {
  const bytes = Uint8Array.from({ length: 26 }, (_, i) => i * 37);
  const id = formatId("art", bytes);
  expect(parseArtifactId(id).ok).toBe(true);
  expect(String(formatId("art", new Uint8Array(26).fill(255)))).toBe(`art_${"7".repeat(26)}`);
  expect(String(formatId("act", new Uint8Array(26)))).toBe(`act_${"a".repeat(26)}`);
  expect(ActorId.safeParse(formatId("act", bytes)).success).toBe(true);
  expect(CommentId.safeParse(formatId("cmt", bytes)).success).toBe(true);
  expect(TokenId.safeParse(formatId("tok", bytes)).success).toBe(true);
  expect(() => formatId("art", new Uint8Array(16))).toThrow(RangeError);
});

test("connection IDs take con_", () => {
  expect(ConnectionId.safeParse(`con_${suffix}`).success).toBe(true);
  expect(ConnectionId.safeParse(`act_${suffix}`).success).toBe(false);
  expect(ConnectionId.safeParse(formatId("con", new Uint8Array(26))).success).toBe(true);
});

test("entity keys are an app's own names, in a form any app can mint", () => {
  for (const ok of [
    "item-42",
    `act_${suffix}`,
    "c1f0a6e2-2b5d-4a51-9a40-2f0f6d2b7a11",
    "a",
    "x.y:z_1",
  ])
    expect(EntityKey.safeParse(ok).success).toBe(true);
  for (const bad of ["", "-lead", ".lead", "has space", "a/b", "x".repeat(129)])
    expect(EntityKey.safeParse(bad).success).toBe(false);
});

test("digests are sha256: and 64 lowercase hex digits", () => {
  expect(Digest.safeParse(`sha256:${"0a".repeat(32)}`).success).toBe(true);
  for (const bad of [
    `sha256:${"0A".repeat(32)}`,
    `sha256:${"0a".repeat(31)}`,
    "0a".repeat(32),
    `md5:${"0a".repeat(32)}`,
  ])
    expect(Digest.safeParse(bad).success).toBe(false);
});

test("revisions are positive integers", () => {
  expect(Revision.safeParse(1).success).toBe(true);
  for (const bad of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 2, "1"])
    expect(Revision.safeParse(bad).success).toBe(false);
});

test('the strong ETag of revision n is "r<n>" and parses back', () => {
  const revision = Revision.parse(12);
  expect(revisionEtag(revision)).toBe('"r12"');
  expect(parseRevisionEtag('"r12"')).toEqual({ ok: true, value: revision });
  for (const bad of ["r12", 'W/"r12"', '"r0"', '"r01"', '"12"', '"r1.5"', "*", ""])
    expect(parseRevisionEtag(bad)).toEqual({ ok: false, error: "malformed-etag" });
});

test("agent tokens are pat_ plus 43 base64url characters", () => {
  const body = "A-_z".repeat(10) + "x9Z";
  expect(AgentToken.safeParse(`pat_${body}`).success).toBe(true);
  expect(AgentToken.safeParse(`pat_${body}=`).success).toBe(false);
  expect(AgentToken.safeParse(`pat_${body.slice(1)}+`).success).toBe(false);
  expect(AgentToken.safeParse(`pat_${body.slice(1)}`).success).toBe(false);
});
