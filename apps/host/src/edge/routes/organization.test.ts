import { expect, test } from "bun:test";
import { organizationRoutes } from "./organization";

const issuer = "https://id.orchard.example";
const audience = "https://team.sites.example";
const externalId = "org-42";
const id = "a".repeat(24);
function setup() {
  const calls: unknown[] = [];
  const proof = {
    issuer,
    audience,
    externalId,
    subject: "actor-1",
    label: "Orchard member",
    role: "member",
    expiresAt: Date.now() + 60000,
  };
  const settings = {
    active: true,
    allowed: true,
    proof: proof as unknown,
    redirect: issuer + "/start",
  };
  const env = {
    MANAGED_DOMAIN: "sites.example",
    HOST_DOMAIN: "team.sites.example",
    MANAGED_HOST_ID: id,
    MANAGED_ORGANIZATION_ID: externalId,
    MANAGED_ORGANIZATION_ISSUER: issuer,
    ORGANIZATION_IDENTITY: {
      async start() {
        return { url: settings.redirect };
      },
      async exchange() {
        return settings.proof;
      },
    },
    HOST_REGISTRY: {
      idFromName: () => id,
      get: () => ({
        allowStart: () => settings.allowed,
        lookup: () => ({
          id,
          slug: "team",
          externalId,
          ownerIssuer: issuer,
          organization: { issuer },
          status: settings.active ? "active" : "suspended",
        }),
      }),
    },
    DIRECTORY: {
      idFromName: () => id,
      get: () => ({
        startOrganizationCredential: (input: unknown) => {
          calls.push(input);
          return true;
        },
      }),
    },
  } as unknown as Env;
  const send = (init: RequestInit = {}) =>
    organizationRoutes.request(
      audience + "/auth/organization/exchange",
      { method: "POST", headers: { Authorization: "Bearer fictional-code" }, ...init },
      env,
    );
  return { settings, proof, send, calls, env };
}
test("only a current membership for this exact workspace can start a credential", async () => {
  const { settings, proof, send, calls } = setup();
  for (const change of [
    { issuer: issuer + "/other" },
    { audience: "https://other.sites.example" },
    { externalId: "org-43" },
    { role: "admin" },
    { expiresAt: Date.now() - 1 },
    { subject: "" },
    { label: "  " },
    { email: "someone@example.com" },
  ]) {
    settings.proof = { ...proof, ...change };
    expect((await send()).status).toBe(403);
  }
  settings.proof = proof;
  settings.active = false;
  expect((await send()).status).toBe(403);
  settings.allowed = false;
  expect((await send()).status).toBe(429);
  expect(calls).toHaveLength(0);
});
test("agent exchange accepts no browser origin or payload and caps the directory lifetime", async () => {
  const { settings, proof, send, calls } = setup();
  expect(
    (await send({ headers: { Origin: issuer, Authorization: "Bearer fictional-code" } })).status,
  ).toBe(403);
  expect((await send({ body: "unexpected" })).status).toBe(403);
  settings.proof = { ...proof, expiresAt: Date.now() + 3600000 };
  const answer = await send();
  expect(answer.status).toBe(200);
  const result = (await answer.json()) as { expiresAt: number };
  expect(result.expiresAt).toBeLessThanOrEqual(Date.now() + 300000);
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({
    issuer,
    subject: proof.subject,
    kind: "agent",
    expiresAt: new Date(result.expiresAt),
  });
});
test("a rejected callback clears its flow cookie and suppresses the referrer", async () => {
  const { env } = setup();
  const response = await organizationRoutes.request(
    audience + "/auth/organization/callback",
    {
      method: "POST",
      headers: { Origin: issuer },
      body: new URLSearchParams({ code: "fictional", state: "wrong" }),
    },
    env,
  );
  expect(response.status).toBe(403);
  expect(response.headers.get("Referrer-Policy")).toBe("no-referrer");
  expect(response.headers.get("Set-Cookie")).toContain("Max-Age=0");
});

test("organization start cannot redirect to another origin or a non-HTTPS protocol", async () => {
  const { settings, env } = setup();
  for (const redirect of [
    "https://other.example/start",
    "blob:" + issuer + "/start",
    "http://id.orchard.example/start",
  ]) {
    settings.redirect = redirect;
    const response = await organizationRoutes.request(audience + "/auth/oidc", {}, env);
    expect(response.status).toBe(503);
    expect(response.headers.has("Location")).toBe(false);
  }
});
