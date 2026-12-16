import { beforeEach, expect, test } from "bun:test";
import { emailRoutes } from "./email";

// The address step and the code step through the same Hono app the Worker mounts at /auth/email.
// The identity Worker and the directory are the only bindings the route reaches, so each records
// its calls: a refused address must never reach the identity Worker. Admission itself is decided
// on SQLite in object/directory/admission.test.ts.

const origin = "https://host.example";
let asked: string[];
let admitted: boolean;
let pending: boolean;
const invited = `art_${"i".repeat(26)}`;

const identity = {
  requestCode: async (address: string) => {
    asked.push(`requestCode ${address}`);
    return 200;
  },
  confirmCode: async (address: string) => {
    asked.push(`confirmCode ${address}`);
    return { status: 400 };
  },
};

const envWith = (creators = "") =>
  ({
    SIGN_IN_PROVIDER: "email",
    CREATORS: creators,
    IDENTITY: identity,
    DIRECTORY: {
      idFromName: () => ({}),
      get: () => ({
        admitsEmail: async (issuer: string, address: string) => {
          asked.push(`admitsEmail ${issuer} ${address}`);
          return admitted;
        },
      }),
    },
    // The artifact a sign-in returns to: the object answers only whether an invitation awaits.
    ARTIFACTS: {
      idFromName: (name: string) => {
        asked.push(`artifact ${name}`);
        return {};
      },
      get: () => ({
        invitationPending: async (address: string) => {
          asked.push(`invitationPending ${address}`);
          return pending;
        },
      }),
    },
  }) as unknown as Env;

beforeEach(() => {
  asked = [];
  admitted = false;
  pending = false;
});

const post = (path: string, body: string, env = envWith()) =>
  emailRoutes.request(
    `${origin}${path}`,
    {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/x-www-form-urlencoded" },
      body,
    },
    env,
  );

test("an address the host has not admitted is refused before the identity Worker is asked", async () => {
  const answer = await post("/", "email=Stranger%40Example.test");
  expect(answer.status).toBe(403);
  const page = await answer.text();
  expect(page).toContain(
    "This address isn’t invited to this host. Ask its admin for an invitation.",
  );
  expect(page).toContain('name="email" type="email" value="stranger@example.test"');
  expect(asked).toEqual(["admitsEmail urn:bricole:better-auth stranger@example.test"]);
});

test("a resend for an address no longer admitted sends nothing", async () => {
  const answer = await post("/", "email=sam%40example.test&resend=1");
  expect(answer.status).toBe(403);
  expect(asked.some((call) => call.startsWith("requestCode"))).toBe(false);
});

test("an admitted address gets a code", async () => {
  admitted = true;
  const answer = await post("/", "email=sam%40example.test");
  expect(answer.status).toBe(303);
  expect(asked).toEqual([
    "admitsEmail urn:bricole:better-auth sam@example.test",
    "requestCode sam@example.test",
  ]);
});

test("an address on CREATORS gets a code without asking the directory", async () => {
  const answer = await post("/", "email=sam%40example.test", envWith(" Sam@Example.test ,"));
  expect(answer.status).toBe(303);
  expect(asked).toEqual(["requestCode sam@example.test"]);
});

test("a code for an address no longer admitted is refused before it is checked", async () => {
  const answer = await post("/confirm", "email=sam%40example.test&otp=123456");
  expect(answer.status).toBe(403);
  expect(asked.some((call) => call.startsWith("confirmCode"))).toBe(false);
});

test("a directory that cannot answer sends no code", async () => {
  const env = envWith();
  (env as unknown as { DIRECTORY: unknown }).DIRECTORY = {
    idFromName: () => ({}),
    get: () => ({
      admitsEmail: async () => {
        throw new Error("the directory is unreachable");
      },
    }),
  };
  const answer = await post("/", "email=sam%40example.test", env);
  expect(answer.status).toBe(503);
  expect(asked).toEqual([]);
});

test("an invitation pending on the artifact a sign-in returns to admits its address", async () => {
  pending = true;
  const next = encodeURIComponent(`/a/${invited}/invitation`);
  const answer = await post(`/?next=${next}`, "email=sam%40example.test");
  expect(answer.status).toBe(303);
  expect(asked).toEqual([
    "admitsEmail urn:bricole:better-auth sam@example.test",
    `artifact ${invited}`,
    "invitationPending sam@example.test",
    "requestCode sam@example.test",
  ]);
});

test("without a pending invitation, the invitation page's sign-in is refused like any other", async () => {
  const next = encodeURIComponent(`/a/${invited}/invitation`);
  const answer = await post(`/?next=${next}`, "email=sam%40example.test");
  expect(answer.status).toBe(403);
  expect(await answer.text()).toContain("This address isn’t invited to this host.");
  expect(asked.some((call) => call.startsWith("requestCode"))).toBe(false);
});

test("only an artifact's invitation page asks its artifact", async () => {
  pending = true;
  for (const next of [`/a/${invited}`, `/a/${invited}/invitations`, `/a/not-an-id/invitation`]) {
    asked = [];
    const answer = await post(`/?next=${encodeURIComponent(next)}`, "email=sam%40example.test");
    expect(answer.status).toBe(403);
    expect(asked).toEqual(["admitsEmail urn:bricole:better-auth sam@example.test"]);
  }
});

test("a malformed code is refused alike for an admitted address and a refused one", async () => {
  for (const isAdmitted of [true, false]) {
    admitted = isAdmitted;
    asked = [];
    const answer = await post("/confirm", "email=sam%40example.test&otp=12345");
    expect(answer.status).toBe(400);
    expect(asked).toEqual([]);
  }
});
