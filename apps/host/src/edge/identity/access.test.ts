import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  createLocalJWKSet,
  createRemoteJWKSet,
  exportJWK,
  generateKeyPair,
  SignJWT,
  type JWK,
  type JWTPayload,
} from "jose";
import { verifyAccessAssertion, type AccessConfig } from "./access";

const config: AccessConfig = {
  teamDomain: "https://bricole-test.cloudflareaccess.com",
  audience: "bricole-test-audience",
};
const expiry = Math.floor(Date.now() / 1000) + 3600;
const claims = {
  iss: config.teamDomain,
  aud: config.audience,
  sub: "subject-sam",
  email: "sam@example.com",
  exp: expiry,
};

function without(claim: keyof typeof claims): JWTPayload {
  return Object.fromEntries(Object.entries(claims).filter(([name]) => name !== claim));
}

let signingKey: CryptoKey;
let otherKey: CryptoKey;
let keys: ReturnType<typeof createLocalJWKSet>;
let publicJwk: JWK;
const rejected = { ok: false, error: { reason: "rejected" } } as const;

beforeAll(async () => {
  const pair = await generateKeyPair("RS256");
  signingKey = pair.privateKey;
  otherKey = (await generateKeyPair("RS256")).privateKey;
  publicJwk = { ...(await exportJWK(pair.publicKey)), kid: "test", use: "sig", alg: "RS256" };
  keys = createLocalJWKSet({ keys: [publicJwk] });
});

async function assertion(payload: JWTPayload, key = signingKey, alg = "RS256"): Promise<string> {
  return new SignJWT(payload).setProtectedHeader({ alg, kid: "test" }).sign(key);
}

describe("verifyAccessAssertion", () => {
  test("verifies the team's signature, issuer and audience, and keeps issuer and subject", async () => {
    expect(await verifyAccessAssertion(await assertion(claims), config, keys)).toEqual({
      ok: true,
      value: {
        issuer: config.teamDomain,
        subject: "subject-sam",
        email: "sam@example.com",
        expiresAt: new Date(expiry * 1000),
      },
    });
  });

  test("accepts an assertion without an email, since email never identifies the actor", async () => {
    const verified = await verifyAccessAssertion(await assertion(without("email")), config, keys);
    expect(verified.ok && verified.value.subject).toBe("subject-sam");
    expect(verified.ok && verified.value.email).toBeUndefined();
  });

  test.each([
    ["another application's audience", { ...claims, aud: "other-application" }],
    ["another team's issuer", { ...claims, iss: "https://other.cloudflareaccess.com" }],
    ["an expired token", { ...claims, exp: Math.floor(Date.now() / 1000) - 60 }],
    ["no subject", without("sub")],
    ["an empty subject", { ...claims, sub: "" }],
    ["no expiry", without("exp")],
  ])("refuses %s", async (_name, payload) => {
    expect(await verifyAccessAssertion(await assertion(payload), config, keys)).toEqual(rejected);
  });

  test("refuses a token signed by a key outside the team's set", async () => {
    expect(await verifyAccessAssertion(await assertion(claims, otherKey), config, keys)).toEqual(
      rejected,
    );
  });

  test("refuses a symmetric token and garbage", async () => {
    const hmac = new TextEncoder().encode("a-shared-secret-of-at-least-32-bytes!");
    const hs256 = await new SignJWT(claims).setProtectedHeader({ alg: "HS256" }).sign(hmac);
    expect(await verifyAccessAssertion(hs256, config, keys)).toEqual(rejected);
    expect(await verifyAccessAssertion("not.a.jwt", config, keys)).toEqual(rejected);
    expect(await verifyAccessAssertion("x".repeat(20_000), config, keys)).toEqual(rejected);
  });
});

// The team's keys through jose's real remote key set, served by a local HTTP server that can
// answer, fail or hang the way a certs endpoint can.
const serveKeys = () => Response.json({ keys: [publicJwk] });
const serveRotatedKeys = () => Response.json({ keys: [{ ...publicJwk, kid: "rotated" }] });
const hang = () => Bun.sleep(500).then(serveKeys);
const fail = () => new Response("down", { status: 500 });

describe("verifyAccessAssertion against a remote key set", () => {
  let answer: () => Response | Promise<Response> = serveKeys;
  const server = Bun.serve({ port: 0, fetch: () => answer() });
  const remote = (timeoutDuration = 2000) =>
    createRemoteJWKSet(new URL("/cdn-cgi/access/certs", server.url), { timeoutDuration });
  afterAll(() => server.stop(true));

  test("verifies with keys the endpoint serves", async () => {
    answer = serveKeys;
    expect((await verifyAccessAssertion(await assertion(claims), config, remote())).ok).toBe(true);
  });

  test("still rejects an assertion whose key the served set does not hold", async () => {
    answer = serveRotatedKeys;
    expect(await verifyAccessAssertion(await assertion(claims), config, remote())).toEqual(
      rejected,
    );
  });

  test.each([
    ["a 503", () => new Response("down", { status: 503 })],
    ["a body that is not JSON", () => new Response("<html>")],
    ["a malformed key set", () => Response.json({ keys: "none" })],
  ])("reports the keys unavailable on %s", async (_name, reply) => {
    answer = reply;
    const verified = await verifyAccessAssertion(await assertion(claims), config, remote());
    expect(verified.ok || verified.error.reason).toBe("unavailable");
  });

  test("reports the keys unavailable when the endpoint times out", async () => {
    answer = hang;
    const verified = await verifyAccessAssertion(await assertion(claims), config, remote(50));
    expect(verified).toEqual({
      ok: false,
      error: { reason: "unavailable", detail: expect.stringContaining("JWKSTimeout") },
    });
  });

  test("reports the keys unavailable when nothing listens", async () => {
    const closed = createRemoteJWKSet(new URL("http://127.0.0.1:9/cdn-cgi/access/certs"));
    const verified = await verifyAccessAssertion(await assertion(claims), config, closed);
    expect(verified.ok || verified.error.reason).toBe("unavailable");
  });

  test("never puts the assertion in the diagnostic", async () => {
    answer = fail;
    const token = await assertion(claims);
    const verified = await verifyAccessAssertion(token, config, remote());
    expect(verified.ok || verified.error.reason === "unavailable").toBe(true);
    expect(JSON.stringify(verified)).not.toContain(token.split(".")[2]);
  });
});
