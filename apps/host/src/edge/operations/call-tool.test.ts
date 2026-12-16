import { expect, test } from "bun:test";
import { operation } from "@bricole/protocol";
import { readBoundedJson } from "../http";
import { invoke } from "./index";

// Codex review of cf78795: callTool's HTTP body is bounded as /a/{id}/tools/{name}'s is, and a JSON
// null is refused rather than read as no arguments.

const bound = operation("callTool").input.bodyBytes;
const artifact = `art_${"a".repeat(26)}`;

const post = (body: string) =>
  new Request("https://localhost/api", {
    method: "POST",
    body,
    headers: { "Content-Length": String(new TextEncoder().encode(body).byteLength) },
  });

test("a body over 1 MiB is 413 too-large, refused before it is read", async () => {
  const read = await readBoundedJson(post(`{"x":"${"a".repeat(2 * 1024 * 1024)}"}`), bound);
  expect(read.ok).toBe(false);
  if (!read.ok) {
    expect(read.error.status).toBe(413);
    expect(((await read.error.json()) as { error: string }).error).toBe("too-large");
  }
});

test("no body is no arguments; a JSON null is read as null", async () => {
  expect(await readBoundedJson(post(""), bound)).toEqual({ ok: true, value: undefined });
  expect(await readBoundedJson(post("null"), bound)).toEqual({ ok: true, value: null });
});

test("a JSON null or array body is refused before any tool runs", async () => {
  // The schemas refuse before the handler, so the call never needs a Worker env.
  const context = {
    env: {} as Env,
    auth: undefined,
    url: new URL("https://localhost/"),
  } as const;
  const path = { artifact, name: "save_items" };
  const refused = await invoke("callTool", context, {
    path,
    query: {},
    body: null,
    expected: undefined,
  });
  expect(refused.ok).toBe(false);
  if (!refused.ok) expect(refused.error.error).toBe("invalid-request");
  const array = await invoke("callTool", context, {
    path,
    query: {},
    body: [],
    expected: undefined,
  });
  expect(!array.ok && array.error.error).toBe("invalid-request");
});

test("a call relayed from a page with anything but a session is 403, before any artifact is asked", async () => {
  // No env: the refusal comes before the supervisor is reached.
  const auth = { credential: { kind: "service-token" }, presented: "service-token" } as never;
  const refused = await invoke(
    "callTool",
    {
      env: {} as Env,
      auth,
      url: new URL("https://localhost/"),
      fromArtifact: `art_${"b".repeat(26)}` as never,
    },
    { path: { artifact, name: "read_items" }, query: {}, body: undefined, expected: undefined },
  );
  expect(!refused.ok && refused.error.error).toBe("forbidden");
  expect(!refused.ok && refused.error.message).toContain("browser session");
});
