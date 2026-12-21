import { beforeAll, describe, expect, test } from "bun:test";
import { ActorId } from "@bricole/protocol";
import { defaultLimits } from "@bricole/protocol/limits";
import { Hono } from "hono";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { googleIssuer, type GoogleProof, type Workspace } from "../../hosting/google";
import type { HostEnv } from "../env";
import { betterAuthIdentity } from "../routes/email";
import { safeNext } from "../routes/session";
import { accessSignIn, verifyAccessAssertion, type AccessIdentity } from "./access";
import type { SessionStart } from "./session";
import {
  completeGoogleSignIn,
  completeSignIn,
  listedCreator,
  planSignIn,
  signIn,
  signInLabel,
  type VerifiedIdentity,
} from "./sign-in";

const day = 24 * 60 * 60 * 1000;
const now = Date.parse("2026-11-30T12:00:00.000Z");
const sessionSeconds = defaultLimits.lifetimes.sessionSeconds;

describe("signInLabel", () => {
  const astral = "\u{1F600}"; // two UTF-16 units

  test("prefers the email and falls back to the subject", () => {
    expect(signInLabel({ email: "sam@example.com", subject: "subject-sam" })).toBe(
      "sam@example.com",
    );
    expect(signInLabel({ email: undefined, subject: "subject-sam" })).toBe("subject-sam");
  });

  test("keeps a pair that ends exactly at 200 units", () => {
    const email = "a".repeat(198) + astral + "tail";
    expect(signInLabel({ email, subject: "s" })).toBe("a".repeat(198) + astral);
  });

  test("drops a pair that the 200-unit cut would split", () => {
    const email = "a".repeat(199) + astral + "tail";
    const label = signInLabel({ email, subject: "s" });
    expect(label).toBe("a".repeat(199));
    expect(label.isWellFormed()).toBe(true);
  });

  test("replaces a lone surrogate already in the claim", () => {
    const label = signInLabel({ email: undefined, subject: "sub\uD800ject" });
    expect(label).toBe("sub�ject");
  });
});

describe("listedCreator", () => {
  test.each([
    ["ada@example.com", "ada@example.com"],
    ["ada@example.com", "ADA@Example.com"],
    [" blake@example.com , Ada@Example.COM ", "ada@example.com"],
    ["ada@example.com,", " ada@example.com "],
  ])("lists %p for %p", (creators, email) => {
    expect(listedCreator(creators, email)).toBe(true);
  });

  test.each([
    [undefined, "ada@example.com"],
    ["", "ada@example.com"],
    [",", "ada@example.com"],
    ["blake@example.com", "ada@example.com"],
    ["ada@example.com.evil.example", "ada@example.com"],
    ["ada@example.com", "da@example.com"],
    ["ada@example.com", undefined],
    ["ada@example.com,", ""],
    [" , ", " "],
  ])("does not list %p for %p", (creators, email) => {
    expect(listedCreator(creators, email)).toBe(false);
  });
});

describe("planSignIn", () => {
  const ada: VerifiedIdentity = {
    issuer: "https://issuer.example",
    subject: "subject-ada",
    email: "ada@example.com",
    emailVerified: true,
    expiresAt: undefined,
  };

  test("a verified email on CREATORS makes a creator and is stored on the session", () => {
    const plan = planSignIn(ada, "ada@example.com", now, sessionSeconds);
    expect(plan.creator).toBe(true);
    expect(plan.verifiedEmail).toBe("ada@example.com");
  });

  test("an unverified email skips CREATORS and is not stored, but still labels the actor", () => {
    const plan = planSignIn(
      { ...ada, emailVerified: false },
      "ada@example.com",
      now,
      sessionSeconds,
    );
    expect(plan.creator).toBe(false);
    expect(plan.verifiedEmail).toBeUndefined();
    expect(plan.label).toBe("ada@example.com");
  });

  test("the session ends at the provider's bound when it comes first", () => {
    const bound = new Date(now + 60 * 60 * 1000);
    expect(
      planSignIn({ ...ada, expiresAt: bound }, undefined, now, sessionSeconds).expiresAt,
    ).toEqual(bound);
  });

  test("the session never outlasts a day, with or without a later provider bound", () => {
    const later = new Date(now + 3 * day);
    expect(
      planSignIn({ ...ada, expiresAt: later }, undefined, now, sessionSeconds).expiresAt,
    ).toEqual(new Date(now + day));
    expect(planSignIn(ada, undefined, now, sessionSeconds).expiresAt).toEqual(new Date(now + day));
  });

  test("an installation's lifetimes.sessionSeconds sets a new session's end", () => {
    expect(planSignIn(ada, undefined, now, 60 * 60).expiresAt).toEqual(
      new Date(now + 60 * 60 * 1000),
    );
  });
});

/** A Worker env that sets only ACCESS_EMAIL_VERIFIED, as accessSignIn reads nothing else. */
function env(flag: string | undefined): Env {
  return { ACCESS_EMAIL_VERIFIED: flag } as Partial<Env> as Env;
}

describe("Access sign-in", () => {
  const config = {
    teamDomain: "https://bricole-test.cloudflareaccess.com",
    audience: "bricole-test-audience",
  };
  const exp = Math.floor(now / 1000) + 3600;
  let identity: AccessIdentity;
  let verifiedIdentity: AccessIdentity;

  beforeAll(async () => {
    const pair = await generateKeyPair("RS256");
    const jwk = { ...(await exportJWK(pair.publicKey)), kid: "test", use: "sig", alg: "RS256" };
    const assertion = await new SignJWT({ email: "sam@example.com" })
      .setProtectedHeader({ alg: "RS256", kid: "test" })
      .setIssuer(config.teamDomain)
      .setAudience(config.audience)
      .setSubject("7335d417-61da-459d-899c-0a01c76a2f94")
      .setExpirationTime(Math.floor(Date.now() / 1000) + 3600)
      .sign(pair.privateKey);
    const verified = await verifyAccessAssertion(
      assertion,
      config,
      createLocalJWKSet({ keys: [jwk] }),
    );
    if (!verified.ok) throw new Error("the test assertion did not verify");
    verifiedIdentity = verified.value;
    identity = { ...verifiedIdentity, expiresAt: new Date(exp * 1000) };
  });

  const managed = {
    MANAGED_DOMAIN: "sites.example",
    MANAGED_HOST_ID: "a".repeat(24),
    MANAGED_OWNER_SUBJECT: "7335d417-61da-459d-899c-0a01c76a2f94",
  };

  async function complete(settings: Partial<Env>, accept = "application/json", disabled = false) {
    const links: unknown[][] = [];
    const sessions: unknown[][] = [];
    const actor = {
      id: ActorId.parse(`act_${"s".repeat(26)}`),
      label: "Sam",
      hostRole: "member",
      canCreate: false,
    };
    const bindings = {
      SIGN_IN_PROVIDER: "access",
      ACCESS_TEAM_DOMAIN: config.teamDomain,
      ACCESS_AUD: config.audience,
      ACCESS_EMAIL_VERIFIED: "true",
      CREATORS: "sam@example.com",
      ...settings,
      ...(settings.MANAGED_DOMAIN ? { HOST_REGISTRY: {} } : {}),
      DIRECTORY: {
        idFromName: () => ({}),
        get: () => ({
          async linkAccess(...args: unknown[]) {
            links.push(args);
            return actor;
          },
          async startSession(...args: unknown[]) {
            sessions.push(args);
            return disabled
              ? { ok: false, error: { error: "disabled" } }
              : { ok: true, value: actor };
          },
        }),
      },
    };
    const app = new Hono<HostEnv>();
    app.get("/auth/access", (c) => completeSignIn(c, accessSignIn(verifiedIdentity, c.env), "/"));
    const response = await app.request("/auth/access", { headers: { Accept: accept } }, bindings);
    return { response, links, sessions };
  }

  test("only a managed owner starts an owner session, ignoring a matching global creator email", async () => {
    const { response, links, sessions } = await complete(managed);
    expect(response.status).toBe(303);
    expect(response.headers.get("Set-Cookie")).toContain("__Host-bricole_session=");
    expect(links).toEqual([
      [identity.issuer, identity.subject, identity.email, false, identity.email],
    ]);
    expect(sessions).toHaveLength(1);
    expect(sessions[0]?.[2]).toEqual(verifiedIdentity.expiresAt);
    expect(sessions[0]?.[4]).toBe(true);
  });

  test("static Access still grants a listed creator and never requests owner bootstrap", async () => {
    const { response, links, sessions } = await complete({});
    expect(response.status).toBe(303);
    expect(links).toEqual([
      [identity.issuer, identity.subject, identity.email, true, identity.email],
    ]);
    expect(sessions[0]?.[4]).toBe(false);
  });

  test("promotion retains the original admissions policy without granting owner sessions", async () => {
    const { response, links, sessions } = await complete({
      MANAGED_DOMAIN: managed.MANAGED_DOMAIN,
      MANAGED_APPS_DOMAIN: "apps.example",
      MANAGED_HOST_ID: "0".repeat(24),
    });
    expect(response.status).toBe(303);
    expect(links).toEqual([
      [identity.issuer, identity.subject, identity.email, true, identity.email],
    ]);
    expect(sessions[0]?.[4]).toBe(false);
  });

  const refused: Partial<Env>[] = [
    {
      MANAGED_DOMAIN: managed.MANAGED_DOMAIN,
      MANAGED_APPS_DOMAIN: "apps.example",
      MANAGED_HOST_ID: managed.MANAGED_HOST_ID,
    },
    { ...managed, MANAGED_OWNER_SUBJECT: managed.MANAGED_OWNER_SUBJECT.toUpperCase() },
    { ...managed, MANAGED_OWNER_SUBJECT: "sam@example.com" },
    { ...managed, ACCESS_TEAM_DOMAIN: config.teamDomain + "/" },
    { ...managed, SIGN_IN_PROVIDER: "oidc" },
    { ...managed, MANAGED_GOOGLE_HOST: true },
    { ...managed, MANAGED_OWNER_SUBJECT: "" },
    { MANAGED_DOMAIN: managed.MANAGED_DOMAIN, MANAGED_HOST_ID: managed.MANAGED_HOST_ID },
    { MANAGED_DOMAIN: managed.MANAGED_DOMAIN },
  ];
  test.each(refused)("refuses %p before any directory write", async (settings) => {
    const { response, links, sessions } = await complete(settings);
    expect(response.status).toBe(403);
    expect(response.headers.has("Set-Cookie")).toBe(false);
    expect(await response.json()).toMatchObject({ error: "forbidden" });
    expect(links).toEqual([]);
    expect(sessions).toEqual([]);
  });

  test("a refused browser learns no owner identity", async () => {
    const { response } = await complete(
      { ...managed, MANAGED_OWNER_SUBJECT: "other-owner" },
      "text/html",
    );
    expect(response.status).toBe(403);
    const body = await response.text();
    expect(body).toContain("Only the owner");
    expect(body).not.toContain("other-owner");
  });

  test("even the managed owner gets no cookie when disabled", async () => {
    const { response } = await complete(managed, "application/json", true);
    expect(response.status).toBe(403);
    expect(response.headers.has("Set-Cookie")).toBe(false);
  });

  test("links the team domain and Access sub, byte for byte as before", () => {
    const plan = planSignIn(accessSignIn(identity, env("true")), undefined, now, sessionSeconds);
    expect(plan.issuer).toBe("https://bricole-test.cloudflareaccess.com");
    expect(plan.subject).toBe("7335d417-61da-459d-899c-0a01c76a2f94");
    expect(plan.label).toBe("sam@example.com");
    expect(plan.expiresAt).toEqual(new Date(exp * 1000));
  });

  test('with ACCESS_EMAIL_VERIFIED "true", the email matches CREATORS and is stored', () => {
    const plan = planSignIn(
      accessSignIn(identity, env("true")),
      "sam@example.com",
      now,
      sessionSeconds,
    );
    expect(plan.creator).toBe(true);
    expect(plan.verifiedEmail).toBe("sam@example.com");
  });

  test.each([undefined, "", "1", "TRUE", "yes"])(
    "with ACCESS_EMAIL_VERIFIED %p, the email is a label only",
    (flag) => {
      const plan = planSignIn(
        accessSignIn(identity, env(flag)),
        "sam@example.com",
        now,
        sessionSeconds,
      );
      expect(plan.issuer).toBe("https://bricole-test.cloudflareaccess.com");
      expect(plan.subject).toBe("7335d417-61da-459d-899c-0a01c76a2f94");
      expect(plan.label).toBe("sam@example.com");
      expect(plan.creator).toBe(false);
      expect(plan.verifiedEmail).toBeUndefined();
    },
  );
});

describe("managed Google sign-in", () => {
  const subject = "owner-sub";
  const employee: GoogleProof = {
    issuer: googleIssuer,
    subject: "employee-sub",
    email: "sam@example.com",
    emailVerified: true,
    hostedDomain: "example.com",
  };
  const site: Workspace = { id: "a".repeat(24), slug: "team", owner: false, creator: false };
  const origin = "https://team.sites.example";
  const actor = { id: ActorId.parse(`act_${"s".repeat(26)}`) };

  async function complete(
    proof: GoogleProof,
    workspace: Workspace,
    settings: Partial<Env> = {},
    at = origin,
  ) {
    const links: unknown[][] = [];
    const sessions: unknown[][] = [];
    const bindings = {
      HOST_DOMAIN: "team.sites.example",
      MANAGED_DOMAIN: "sites.example",
      MANAGED_GOOGLE: "auth.sites.example",
      MANAGED_GOOGLE_HOST: true,
      MANAGED_HOST_ID: site.id,
      MANAGED_OWNER_SUBJECT: subject,
      GOOGLE_IDENTITY: {},
      HOST_REGISTRY: {},
      SIGN_IN_PROVIDER: "oidc",
      CREATORS: employee.email,
      ...settings,
      DIRECTORY: {
        idFromName: () => ({}),
        get: () => ({
          async linkAccess(...args: unknown[]) {
            links.push(args);
            return actor;
          },
          async startSession(...args: unknown[]) {
            sessions.push(args);
            return { ok: true, value: actor };
          },
        }),
      },
    };
    const app = new Hono<HostEnv>();
    app.get("/", (c) => completeGoogleSignIn(c, proof, workspace, "/library"));
    const response = await app.request(at, {}, bindings);
    return { response, links, sessions };
  }

  test("a member gets a short session but no creator or bootstrap grant, even with a listed email", async () => {
    const start = Date.now();
    const { response, links, sessions } = await complete(employee, site);
    expect(response.status).toBe(303);
    expect(response.headers.get("Location")).toBe("/library");
    expect(response.headers.get("Set-Cookie")).toContain("__Host-bricole_session=");
    expect(links).toEqual([
      [googleIssuer, employee.subject, employee.email, false, employee.email],
    ]);
    expect(sessions).toHaveLength(1);
    const end = sessions[0]?.[2];
    expect(
      end instanceof Date &&
        end.getTime() >= start + day / 3 &&
        end.getTime() <= Date.now() + day / 3,
    ).toBe(true);
    expect(sessions[0]?.slice(3)).toEqual([employee.email, false]);
  });

  test("a creator default is initial only and a shorter installation lifetime still wins", async () => {
    const { links, sessions } = await complete(
      employee,
      { ...site, creator: true },
      {
        LIMITS: JSON.stringify({ lifetimes: { sessionSeconds: 600 } }),
      },
    );
    expect(links[0]?.[3]).toBe("initial");
    const end = sessions[0]?.[2];
    expect(end instanceof Date && end.getTime() <= Date.now() + 600_000).toBe(true);
    expect(sessions[0]?.[4]).toBe(false);
  });

  test("only the reserved Google subject may ask the directory to bootstrap", async () => {
    const { sessions } = await complete({ ...employee, subject }, { ...site, owner: true });
    expect(sessions[0]?.[4]).toBe(true);
  });

  test("rejects inconsistent proof, binding or workspace before any directory write", async () => {
    for (const attempt of [
      complete({ ...employee, issuer: "https://issuer.example" }, site),
      complete({ ...employee, subject: "" }, site),
      complete({ ...employee, subject: "bad\0sub" }, site),
      complete({ ...employee, email: "" }, site),
      complete(employee, { ...site, owner: true }),
      complete({ ...employee, subject }, site),
      complete(employee, { ...site, id: "b".repeat(24) }),
      complete(employee, { ...site, slug: "other" }),
      complete(employee, site, { MANAGED_GOOGLE_HOST: false }),
      complete(employee, site, { MANAGED_GOOGLE: "other.sites.example" }),
      complete(employee, site, { SIGN_IN_PROVIDER: "access" }),
      complete(employee, site, { MANAGED_OWNER_SUBJECT: "" }),
      complete(employee, site, {}, "https://other.sites.example"),
    ]) {
      const { response, links, sessions } = await attempt;
      expect(response.status).toBe(403);
      expect(response.headers.has("Set-Cookie")).toBe(false);
      expect(links).toEqual([]);
      expect(sessions).toEqual([]);
    }
  });
});

describe("email sign-in", () => {
  test("links Better Auth's user ID under urn:bricole:better-auth, byte for byte as before", () => {
    const plan = planSignIn(
      betterAuthIdentity("hV3kq9Zr2mYbX1cT8wLp0sNd", "sam@example.com"),
      "sam@example.com",
      now,
      sessionSeconds,
    );
    expect(plan).toEqual({
      issuer: "urn:bricole:better-auth",
      subject: "hV3kq9Zr2mYbX1cT8wLp0sNd",
      label: "sam@example.com",
      creator: true,
      expiresAt: new Date(now + day),
      verifiedEmail: "sam@example.com",
    });
  });
});

/** A route that answers as the sign-in routes do once the directory answered `started`. */
function route(started: SessionStart): Hono<HostEnv> {
  const app = new Hono<HostEnv>();
  app.get("/auth/access", (c) =>
    signIn(
      c,
      async () => started,
      safeNext(c.req.query("next"), "/"),
      () => c.text("missing", 400),
    ),
  );
  return app;
}

describe("signIn", () => {
  // completeSignIn and /auth/dev both answer through signIn once the directory has been asked to
  // start the session. /auth/access needs a verified Cloudflare Access assertion, which a local
  // Worker cannot get, so its refusal of a disabled actor is checked here with the directory's
  // answer given; /auth/dev's and /auth/email's run on the local Worker against the real directory.
  const sam = {
    id: ActorId.parse(`act_${"s".repeat(26)}`),
    label: "Sam Rivera",
    canCreate: false,
    hostRole: "member" as const,
  };

  const next = "/auth/access?next=%2Fa%2Fart_abcdefghijklmnopqrstuvwxyz";

  test("a started session goes back to next", async () => {
    const answer = await route({ ok: true, value: sam }).request(next);
    expect(answer.status).toBe(303);
    expect(answer.headers.get("Location")).toBe("/a/art_abcdefghijklmnopqrstuvwxyz");
  });

  test("a disabled actor gets a 403 page saying access is turned off, not the signed-out page", async () => {
    const answer = await route({ ok: false, error: { error: "disabled" } }).request(next, {
      headers: { Accept: "text/html" },
    });
    expect(answer.status).toBe(403);
    expect(answer.headers.get("Location")).toBeNull();
    const page = await answer.text();
    expect(page).toContain("Access to this site is turned off");
    expect(page).toContain("Ask the person who runs this site");
  });

  test("a disabled actor's API client gets forbidden as JSON", async () => {
    const answer = await route({ ok: false, error: { error: "disabled" } }).request(next);
    expect(answer.status).toBe(403);
    expect(await answer.json()).toEqual({
      error: "forbidden",
      message:
        "Access to this host is turned off for this account, so no session was started. Ask the host's operator.",
    });
  });

  test("an actor the directory does not have is the route's own answer", async () => {
    const answer = await route({ ok: false, error: { error: "not-found" } }).request(next);
    expect(answer.status).toBe(400);
    expect(await answer.text()).toBe("missing");
  });
});
