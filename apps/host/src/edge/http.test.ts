import { expect, test } from "bun:test";
import { ActorId, Digest } from "@bricole/protocol";
import { answerResponse, recheckAfterBody } from "./http";
import type { Authenticated } from "./identity/authenticate";

// Codex review of 62420e5, optional finding: each success renders with its named headers, its
// body kind and its status.

test("a 201 carries its Location and ETag beside the JSON", async () => {
  const response = answerResponse({
    ok: true,
    status: 201,
    json: { id: "art_x" },
    headers: { ETag: '"r1"', Location: "/api/artifacts/art_x" },
  });
  expect(response.status).toBe(201);
  expect(response.headers.get("ETag")).toBe('"r1"');
  expect(response.headers.get("Location")).toBe("/api/artifacts/art_x");
  expect(await response.json()).toEqual({ id: "art_x" });
});

test("a 204 has no body", async () => {
  const response = answerResponse({ ok: true, status: 204 });
  expect(response.status).toBe(204);
  expect(await response.text()).toBe("");
});

test("bytes answer with their media type and length", async () => {
  const bytes = new TextEncoder().encode("<p>hi</p>");
  const digest = Digest.parse(`sha256:${"0c".repeat(32)}`);
  const response = answerResponse({
    ok: true,
    status: 200,
    bytes,
    info: { digest, size: bytes.length, type: "text/html; charset=utf-8" },
  });
  expect(response.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
  expect(response.headers.get("Content-Length")).toBe(String(bytes.length));
  expect(await response.text()).toBe("<p>hi</p>");
});

// A file's bytes over /api download; they never render as a page of the host origin.
test("bytes download, unsniffed and sandboxed, whatever their media type", async () => {
  const bytes = new Uint8Array([0x3c, 0x73, 0x76, 0x67, 0x00, 0xff, 0x3e]);
  const digest = Digest.parse(`sha256:${"0d".repeat(32)}`);
  const response = answerResponse({
    ok: true,
    status: 200,
    bytes,
    info: { digest, size: bytes.length, type: "image/svg+xml" },
  });
  expect(response.headers.get("Content-Disposition")).toBe("attachment");
  expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
  expect(response.headers.get("Content-Security-Policy")).toBe(
    "sandbox; default-src 'none'; frame-ancestors 'none'",
  );
  expect(response.headers.get("Content-Type")).toBe("image/svg+xml");
  expect(response.headers.get("Content-Length")).toBe(String(bytes.length));
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
});

test("JSON answers carry no download headers", () => {
  const response = answerResponse({ ok: true, status: 200, json: {} });
  expect(response.headers.get("Content-Disposition")).toBeNull();
  expect(response.headers.get("Content-Security-Policy")).toBeNull();
});

test("a refusal is the registry's status with its fields and headers", async () => {
  const response = answerResponse({
    ok: false,
    error: { error: "insufficient_scope", message: "Needs bricole:write." },
    headers: { "WWW-Authenticate": 'Bearer error="insufficient_scope", scope="bricole:write"' },
  });
  expect(response.status).toBe(403);
  expect(response.headers.get("WWW-Authenticate")).toContain("insufficient_scope");
  expect(await response.json()).toEqual({
    error: "insufficient_scope",
    message: "Needs bricole:write.",
  });
});

// Codex review of d27b3f6, must-fix: a publish credential is resolved again after its body
// arrived. The directory's answer for an expired or revoked credential is no caller
// (object/directory/publish-credentials.test.ts); here that answer, at the second check, is a 401.
const minted: Authenticated = {
  actor: {
    id: ActorId.parse(`act_${"a".repeat(26)}`),
    label: "Avery (fictional)",
    canCreate: false,
    hostRole: "member",
  },
  presented: "publish-credential",
  credential: {
    kind: "delegated",
    tokenScopes: ["bricole:write"],
    connectionScopes: ["bricole:write"],
  },
  source: { kind: "publish-credential" },
};

test("a publish credential valid at the first check and expired at the second answers 401", async () => {
  const answer = await recheckAfterBody(minted, async () => undefined);
  if (!(answer instanceof Response)) throw new Error("expected the 401");
  expect(answer.status).toBe(401);
  expect(((await answer.json()) as { error: string }).error).toBe("unauthenticated");
});

test("a publish credential still live at the second check dispatches with that caller", async () => {
  const fresh: Authenticated = { ...minted };
  expect(await recheckAfterBody(minted, async () => fresh)).toBe(fresh);
});

test("any other credential is not asked again", async () => {
  const token: Authenticated = {
    ...minted,
    presented: "service-token",
    credential: { kind: "service-token" },
    source: { kind: "token", digest: "fictional-digest" },
  };
  let asked = false;
  const again = async () => {
    asked = true;
    return undefined;
  };
  expect(await recheckAfterBody(token, again)).toBe(token);
  expect(await recheckAfterBody(undefined, again)).toBeUndefined();
  expect(asked).toBe(false);
});
