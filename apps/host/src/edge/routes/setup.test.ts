import { beforeAll, beforeEach, expect, test } from "bun:test";
import { timingSafeEqual } from "node:crypto";
import { ActorId } from "@bricole/protocol";
import { setup } from "./setup";

// The form's checks before the directory is asked to claim, through the same Hono
// app the Worker routes to. The directory is the only binding they could reach, so it answers the
// session and marker reads and records every call; the claim itself, its transaction and the
// migration run on SQLite in object/directory/first-admin.test.ts, and the whole path on the local
// Worker.

const origin = "https://host.example";
const avery = ActorId.parse(`act_${"a".repeat(26)}`);
const secret = "s".repeat(43);
const code = "c".repeat(43);
const member = { id: avery, label: "Avery Fictional", hostRole: "member", canCreate: false };

let asked: string[];
let answers: Record<string, unknown>;
const envWith = (setupCode: string | undefined) =>
  ({
    ...(setupCode === undefined ? {} : { SETUP_CODE: setupCode }),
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
  }) as unknown as Env;
const env = envWith(code);

// workerd's constant-time compare, which Bun's Web Crypto lacks.
beforeAll(() => {
  const subtle = crypto.subtle as SubtleCrypto & { timingSafeEqual?: unknown };
  subtle.timingSafeEqual ??= (a: ArrayBufferView, b: ArrayBufferView) =>
    timingSafeEqual(a as Uint8Array, b as Uint8Array);
});

beforeEach(() => {
  asked = [];
  answers = {
    setupClosed: false,
    actorForSession: member,
    claimFirstAdmin: { ok: true, value: { ...member, hostRole: "admin", canCreate: true } },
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
const get = (headers: Record<string, string>, on = env) =>
  setup.request(`${origin}/setup`, { headers }, on);
const post = (fields: Record<string, string>, headers: Record<string, string>, on = env) =>
  setup.request(
    `${origin}/setup`,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", ...headers },
      body: new URLSearchParams(fields).toString(),
    },
    on,
  );
const claim = async (fields: Record<string, string> = {}, headers: Record<string, string> = {}) =>
  post({ csrf: await csrfOf(secret), code, ...fields }, { ...cookie, Origin: origin, ...headers });
const errorOf = async (answer: Response) => ((await answer.json()) as { error: string }).error;

test("an unset, short or overlong SETUP_CODE answers 404 before anything else is read", async () => {
  for (const unset of [
    envWith(undefined),
    envWith(""),
    envWith("c".repeat(31)),
    envWith("c".repeat(1025)),
  ]) {
    expect((await get(cookie, unset)).status).toBe(404);
    const answer = await post({ csrf: await csrfOf(secret), code: "" }, cookie, unset);
    expect(answer.status).toBe(404);
  }
  expect(asked).toEqual([]);
});

test("once the host has had an admin, /setup answers 404 to everyone", async () => {
  answers["setupClosed"] = true;
  expect((await get(cookie)).status).toBe(404);
  const answer = await claim();
  expect(answer.status).toBe(404);
  expect(await errorOf(answer)).toBe("not-found");
  expect(asked).toEqual(["setupClosed", "setupClosed"]);
});

test("a signed-out browser is sent through sign-in and back", async () => {
  answers["actorForSession"] = undefined;
  const answer = await get({});
  expect(answer.status).toBe(303);
  expect(answer.headers.get("Location")).toBe("/auth/sign-in?next=%2Fsetup");
});

test("a signed-in browser gets the form, with its session's csrf field", async () => {
  const answer = await get(cookie);
  expect(answer.status).toBe(200);
  const html = await answer.text();
  expect(html).toContain(`name="csrf" value="${await csrfOf(secret)}"`);
  expect(html).toContain('action="/setup"');
});

test("a claim without a session, or with a bearer, is refused before any claim", async () => {
  answers["actorForSession"] = undefined;
  const signedOut = await claim();
  expect(signedOut.status).toBe(401);
  expect(await errorOf(signedOut)).toBe("unauthenticated");
  answers["actorForSession"] = member;
  const bearer = await claim({}, { Authorization: `Bearer pat_${"t".repeat(43)}` });
  expect(bearer.status).toBe(403);
  expect(await errorOf(bearer)).toBe("forbidden");
  expect(asked).not.toContain("claimFirstAdmin");
});

test("a cross-origin post, or one without the session's csrf field, claims nothing", async () => {
  const foreign = await claim({}, { Origin: "https://evil.example" });
  const noOrigin = await post({ csrf: await csrfOf(secret), code }, cookie);
  const wrongToken = await claim({ csrf: await csrfOf("another session") });
  for (const answer of [foreign, noOrigin, wrongToken]) {
    expect(answer.status).toBe(403);
    expect(await errorOf(answer)).toBe("csrf");
  }
  expect(asked).not.toContain("claimFirstAdmin");
});

test("a wrong code redraws the form without echoing it, and claims nothing", async () => {
  const sent = `${"c".repeat(42)}x`;
  const answer = await claim({ code: sent }, { Accept: "text/html" });
  expect(answer.status).toBe(403);
  const html = await answer.text();
  expect(html).toContain('role="alert"');
  expect(html).not.toContain(sent);
  expect(await errorOf(await claim({ code: "" }))).toBe("forbidden");
  expect(asked).not.toContain("claimFirstAdmin");
});

test("the right code claims as the session's actor and lands on People", async () => {
  const answer = await claim({ code: `  ${code}\n` });
  expect(answer.status).toBe(303);
  expect(answer.headers.get("Location")).toBe("/people");
  expect(asked).toContain("claimFirstAdmin");
});

test("a claim the directory refuses answers what it found", async () => {
  answers["claimFirstAdmin"] = { ok: false, error: { error: "setup-closed" } };
  expect((await claim()).status).toBe(404);
  answers["claimFirstAdmin"] = { ok: false, error: { error: "credential-ended" } };
  expect((await claim()).status).toBe(401);
});
