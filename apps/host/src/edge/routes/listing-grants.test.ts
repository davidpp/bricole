import { beforeAll, beforeEach, expect, test } from "bun:test";
import { timingSafeEqual } from "node:crypto";
import { ActorId, ArtifactId, type OperationName } from "@bricole/protocol";
import { http } from "../http";
import { invoke } from "../operations";
import { pageNotAllowed } from "../operations/list-artifacts";
import { listingAllowPath, listingGrants, listingRevokePath } from "./listing-grants";

// The host's own entry points for a page's listing: the relayed GET /api/artifacts and
// the viewer's two forms, through the same Hono apps the Worker routes to. The directory is the
// only binding these refusals could reach, so it answers the identity lookups and records every
// other call; a refusal must come before any of those.

const origin = "https://host.example";
const avery = ActorId.parse(`act_${"a".repeat(26)}`);
const page = ArtifactId.parse(`art_${"p".repeat(26)}`);
const secret = "s".repeat(43);
const pat = `pat_${"t".repeat(43)}`;
const admin = { id: avery, label: "Avery Fictional", hostRole: "admin", canCreate: true };

let asked: string[];
let answers: Record<string, unknown>;
const env = {
  DIRECTORY: {
    idFromName: () => ({}),
    get: () =>
      new Proxy(
        {},
        {
          get: (_target, name) =>
            name === "then"
              ? undefined
              : async () => {
                  asked.push(String(name));
                  return answers[String(name)];
                },
        },
      ),
  },
  // The page's own object: its head, as it serves, asks to list everything.
  ARTIFACTS: {
    idFromName: () => ({}),
    get: () => ({
      readListing: async () => {
        asked.push("readListing");
        return { ok: true, value: { listing: {} } };
      },
      listingAsked: async () => {
        asked.push("listingAsked");
        return { ok: true, value: { listing: {} } };
      },
    }),
  },
} as unknown as Env;

// workerd's constant-time compare, which Bun's Web Crypto lacks: the CSRF check calls it.
beforeAll(() => {
  const subtle = crypto.subtle as SubtleCrypto & { timingSafeEqual?: unknown };
  subtle.timingSafeEqual ??= (a: ArrayBufferView, b: ArrayBufferView) =>
    timingSafeEqual(a as Uint8Array, b as Uint8Array);
});

beforeEach(() => {
  asked = [];
  answers = {
    actorForSession: admin,
    actorForToken: { ...admin, token: `tok_${"k".repeat(26)}` },
    listForPage: { ok: false, error: { error: "not-allowed" } },
  };
});

/** The session's CSRF token, as identity/csrf.ts derives it from the cookie's secret. */
async function csrfOf(session: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(session),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode("bricole-csrf-v1"));
  return btoa(String.fromCharCode(...new Uint8Array(mac)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

const cookie = { Cookie: `__Host-bricole_session=${secret}` };

const relayed = (headers: Record<string, string>) =>
  http.request(
    `${origin}/api/artifacts?relation=owned`,
    { headers: { "Bricole-From-Artifact": page, ...headers } },
    env,
  );

const body = async (answer: Response) =>
  (await answer.json()) as { error: string; message: string };

test("a relayed listing with a pat_ is refused before the directory lists anything", async () => {
  const answer = await relayed({ Authorization: `Bearer ${pat}` });
  expect(answer.status).toBe(403);
  expect((await body(answer)).message).toContain("only with a browser session");
  expect(asked).not.toContain("listForPage");
});

test("a bearer beside a valid session and its token is judged by the bearer alone", async () => {
  const answer = await relayed({
    ...cookie,
    "X-Bricole-CSRF": await csrfOf(secret),
    Authorization: `Bearer ${pat}`,
  });
  expect(answer.status).toBe(403);
  expect((await body(answer)).error).toBe("forbidden");
  expect(asked).not.toContain("actorForSession");
  expect(asked).not.toContain("listForPage");
});

test("a relayed listing without the page's CSRF token is refused", async () => {
  for (const sent of [{}, { "X-Bricole-CSRF": await csrfOf("another session") }]) {
    const answer = await relayed({ ...cookie, ...sent });
    expect(answer.status).toBe(403);
    expect((await body(answer)).error).toBe("csrf");
  }
  expect(asked).not.toContain("listForPage");
});

test("a session's relayed listing asks the directory for the page, and its refusal names the bar", async () => {
  const answer = await relayed({ ...cookie, "X-Bricole-CSRF": await csrfOf(secret) });
  expect(answer.status).toBe(403);
  expect(await body(answer)).toEqual({ error: "forbidden", message: pageNotAllowed });
  // The page's object is asked what its head requests now, then the directory decides.
  expect(asked.filter((name) => name === "readListing" || name === "listForPage")).toEqual([
    "readListing",
    "listForPage",
  ]);
});

const post = (path: string, fields: Record<string, string>, headers: Record<string, string>) =>
  listingGrants.request(
    `${origin}${path}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", ...headers },
      body: new URLSearchParams(fields).toString(),
    },
    env,
  );

for (const path of [listingAllowPath, listingRevokePath]) {
  const fields = async () => ({ csrf: await csrfOf(secret), artifact: page, scope: "[]" });

  test(`${path} refuses a foreign Origin and a missing or wrong csrf field`, async () => {
    const foreign = await post(path, await fields(), { ...cookie, Origin: "https://evil.example" });
    const none = await post(path, { artifact: page, scope: "[]" }, { ...cookie, Origin: origin });
    const wrong = await post(
      path,
      { ...(await fields()), csrf: await csrfOf("another session") },
      { ...cookie, Origin: origin },
    );
    for (const answer of [foreign, none, wrong]) {
      expect(answer.status).toBe(403);
      expect((await body(answer)).error).toBe("csrf");
    }
    expect(asked.filter((name) => name !== "actorForSession")).toEqual([]);
  });

  test(`${path} refuses a bearer, and an oversized form apart from a CSRF failure`, async () => {
    const bearer = await post(path, await fields(), {
      ...cookie,
      Origin: origin,
      Authorization: `Bearer ${pat}`,
    });
    expect(bearer.status).toBe(403);
    expect((await body(bearer)).error).toBe("forbidden");
    const large = await post(
      path,
      { ...(await fields()), padding: "x".repeat(17 * 1024) },
      { ...cookie, Origin: origin },
    );
    expect(large.status).toBe(413);
    expect((await body(large)).error).toBe("too-large");
    expect(asked.filter((name) => name !== "actorForSession")).toEqual([]);
  });
}

test("a revoke answers with the page, or with Settings for return=settings and nothing else", async () => {
  answers["revokeListing"] = { ok: true, value: undefined };
  const revoke = async (extra: Record<string, string>) =>
    (
      await post(
        listingRevokePath,
        { csrf: await csrfOf(secret), artifact: page, ...extra },
        { ...cookie, Origin: origin },
      )
    ).headers.get("Location");
  expect(await revoke({})).toBe(`/a/${page}`);
  expect(await revoke({ return: "settings" })).toBe("/settings");
  for (const other of ["/settings", "https://evil.example/", "people"])
    expect(await revoke({ return: other })).toBe(`/a/${page}`);
  expect(asked.filter((name) => name === "revokeListing")).toHaveLength(5);
});

test("the host-wide PUT refuses a scope in its body rather than ignore it", async () => {
  const put = (sent: string | undefined) =>
    http.request(
      `${origin}/api/host/listing-grants/${page}`,
      {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${pat}`,
          "Content-Type": "application/json",
          ...(sent === undefined ? {} : { "Content-Length": String(sent.length) }),
        },
        ...(sent === undefined ? {} : { body: sent }),
      },
      env,
    );
  const scoped = await put(JSON.stringify({ property: ["project=apollo"] }));
  expect(scoped.status).toBe(400);
  expect((await body(scoped)).message).toContain("property");
  expect(asked).not.toContain("setHostListingGrant");
  answers["setHostListingGrant"] = {
    ok: true,
    value: {
      artifact: page,
      title: "Fictional page",
      scope: [],
      grantedBy: avery,
      grantedAt: "2026-11-29T12:00:00.000Z",
    },
  };
  for (const sent of [undefined, "{}"]) {
    const answer = await put(sent);
    expect(answer.status).toBe(200);
  }
});

test("a delegated admin connection is insufficient_scope on every host-wide operation, over HTTP and MCP", async () => {
  // A delegated token needs an OAuth consent this harness cannot run, so the caller it resolves to
  // is given directly to the handler HTTP and MCP both call. No directory is reachable.
  const auth = {
    actor: admin,
    presented: "oauth",
    credential: {
      kind: "delegated",
      tokenScopes: ["bricole:read", "bricole:write", "bricole:share"],
      connectionScopes: ["bricole:read", "bricole:write", "bricole:share"],
    },
    source: { kind: "connection", id: `con_${"c".repeat(26)}` },
  } as never;
  const calls: [OperationName, Record<string, unknown>, unknown][] = [
    ["listListingGrants", {}, undefined],
    ["setListingGrant", { artifact: page }, {}],
    ["removeListingGrant", { artifact: page }, undefined],
  ];
  for (const [name, path, sent] of calls) {
    const answer = await invoke(
      name,
      { env: {} as Env, auth, url: new URL(`${origin}/`) },
      { path, query: {}, body: sent, expected: undefined },
    );
    expect(!answer.ok && answer.error.error).toBe("insufficient_scope");
  }
});
