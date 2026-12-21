import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { timingSafeEqual } from "node:crypto";
import { ActorId, type OperationName } from "@bricole/protocol";
import { http, recheckAfterBody } from "../http";
import { artifactMcp } from "../mcp/artifact";
import { authoring } from "../mcp/authoring";
import { oauth } from "../oauth";
import { invoke } from "../operations";
import { view } from "../origin/view";
import { emailRoutes } from "../routes/email";
import { oidcRoutes } from "../routes/oidc";
import { session } from "../routes/session";
import { setup } from "../routes/setup";
import { shareLinks } from "../routes/share-link";
import { Hono } from "hono";
import type { HostEnv } from "../env";
import { agentEvents } from "../origin/events";
import { csrfRefusal, csrfToken } from "./csrf";

import { canSendEmail } from "./provider";

// An organization's workspace through the same routers the Worker uses. The directory is a
// recorder, so each refusal also shows that nothing was read or written behind it.

const origin = "https://team.sites.example";
const artifact = `art_${"a".repeat(26)}`;
const pat = `pat_${"t".repeat(43)}`;
const secret = "s".repeat(43);
const actor = {
  id: ActorId.parse(`act_${"b".repeat(26)}`),
  label: "Blake Fictional",
  hostRole: "creator",
  canCreate: true,
};
const token = { ...actor, token: `tok_${"k".repeat(26)}` };

let asked: string[];
let answers: Record<string, () => unknown>;
const recorder = {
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
                return answers[String(name)]?.();
              },
      },
    ),
};
const environment = (settings: Record<string, unknown> = {}) =>
  ({
    MANAGED_ORGANIZATION_ID: "org-fictional",
    MANAGED_DOMAIN: "sites.example",
    MANAGED_HOST_ID: "a".repeat(24),
    HOST_REGISTRY: {},
    SIGN_IN_PROVIDER: "oidc",
    DIRECTORY: recorder,
    ARTIFACTS: recorder,
    ...settings,
  }) as unknown as Env;
const env = environment();

// workerd's constant-time compare, which Bun's Web Crypto lacks.
beforeAll(() => {
  const subtle = crypto.subtle as SubtleCrypto & { timingSafeEqual?: unknown };
  subtle.timingSafeEqual ??= (a: ArrayBufferView, b: ArrayBufferView) =>
    timingSafeEqual(a as Uint8Array, b as Uint8Array);
});

beforeEach(() => {
  asked = [];
  answers = {};
});

/** Operation `name` on Blake, as the operator token calls it. */
const call = (name: OperationName, on: Env) =>
  invoke(
    name,
    { env: on, auth: { kind: "operator" }, url: new URL(`${origin}/`) },
    { path: { actor: actor.id }, query: {}, body: undefined, expected: undefined },
  );

/** One tools/list on the authoring server. */
const list = (authorization?: string) =>
  authoring.request(
    `${origin}/mcp`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        ...(authorization === undefined ? {} : { Authorization: authorization }),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    },
    env,
  );

const ended = async () => undefined;

test.each([
  ["GET", "/.well-known/oauth-authorization-server"],
  ["GET", "/oauth/authorize"],
  ["POST", "/oauth/authorize"],
  ["POST", "/oauth/token"],
  ["GET", "/oauth/cli"],
])("%s %s is not found", async (method, path) => {
  const answer = await oauth.request(`${origin}${path}`, { method }, env);
  expect(answer.status).toBe(404);
  expect(asked).toEqual([]);
});

describe("every other way to sign in is not found, whatever provider is named", () => {
  test.each(["", "org-fictional"])("with the organization ID %p", async (id) => {
    const on = (provider: string) =>
      environment({
        MANAGED_ORGANIZATION_ID: id,
        SIGN_IN_PROVIDER: provider,
        DEV_SIGNIN: "1",
        SETUP_CODE: "c".repeat(43),
      });
    const local = `http://localhost/auth/dev?actor=${actor.id}`;
    const refused = [
      await session.request(`${origin}/auth/access`, {}, on("access")),
      await session.request(local, { headers: { Host: "localhost" } }, on("oidc")),
      await emailRoutes.request(`${origin}/`, {}, on("email")),
      await oidcRoutes.request(`${origin}/`, {}, on("oidc")),
      await oidcRoutes.request(`${origin}/callback/oidc`, {}, on("oidc")),
      await setup.request(`${origin}/setup`, {}, on("oidc")),
    ];
    expect(refused.map((answer) => answer.status)).toEqual([404, 404, 404, 404, 404, 404]);
    expect(asked).toEqual([]);
  });
});

describe("local admission, roles and tokens", () => {
  test.each<OperationName>([
    "createActor",
    "setHostRole",
    "issueToken",
    "setAdmissionMode",
    "admitEmail",
  ])("%s is refused even for the operator", async (name) => {
    const answer = await call(name, env);
    expect(!answer.ok && answer.error.error).toBe("forbidden");
    expect(asked).toEqual([]);
  });

  test("disabling someone still works", async () => {
    answers["disableActor"] = () => ({
      ok: true,
      value: { actor, revokedConnections: [], revokedTokens: [] },
    });
    expect((await call("disableActor", env)).ok).toBe(true);
    expect(asked).toEqual(["disableActor"]);
  });

  test("any other host still issues a token", async () => {
    answers["issueToken"] = () => ({ ok: true, value: { actor, tokenId: token.token } });
    const answer = await call("issueToken", environment({ MANAGED_ORGANIZATION_ID: undefined }));
    expect(answer.ok).toBe(true);
  });
});

describe("share links", () => {
  const auth = {
    actor,
    presented: "session",
    credential: { kind: "session" },
    source: { kind: "session", digest: "d" },
  } as never;

  test.each<[OperationName, unknown]>([
    ["setShareLink", { enabled: true }],
    ["resetShareLink", undefined],
  ])("%s cannot open one", async (name, body) => {
    const answer = await invoke(
      name,
      { env, auth, url: new URL(`${origin}/`) },
      { path: { artifact }, query: {}, body, expected: undefined },
    );
    expect(!answer.ok && answer.error.error).toBe("forbidden");
    expect(asked).toEqual([]);
  });

  test("an exchange, a held visit and the visitor origin reach no artifact", async () => {
    const exchange = await shareLinks.request(
      `${origin}/s/${artifact}`,
      {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/x-www-form-urlencoded" },
        body: `secret=${secret}`,
      },
      env,
    );
    expect(exchange.status).toBe(404);
    const cookie = `__Host-bricole_visit_${"a".repeat(26)}=${secret}`;
    const opened = await shareLinks.request(
      `${origin}/s/${artifact}`,
      { headers: { Cookie: cookie } },
      env,
    );
    expect(opened.status).toBe(200);
    const visitor = await view.fetch(
      new Request(`https://view-${"a".repeat(26)}.apps.example/`),
      environment({ APPS_DOMAIN: "apps.example", HOST_DOMAIN: "team.sites.example" }),
      {} as ExecutionContext,
    );
    expect(visitor.status).toBe(404);
    expect(asked).toEqual([]);
  });
});

describe("MCP", () => {
  test("a live bearer token lists tools", async () => {
    answers["actorForToken"] = () => token;
    const answer = await list(`Bearer ${pat}`);
    expect(answer.status).toBe(200);
    expect(await answer.text()).toContain("list_artifacts");
  });

  test("a token that ends while the body arrives runs nothing", async () => {
    let reads = 0;
    answers["actorForToken"] = () => (reads++ === 0 ? token : undefined);
    expect((await list(`Bearer ${pat}`)).status).toBe(401);
  });

  test("no credential is offered no OAuth sign-in, and no metadata names one", async () => {
    const answer = await list();
    expect(answer.status).toBe(401);
    expect(answer.headers.get("WWW-Authenticate")).not.toContain("resource_metadata");
    const metadata = "/.well-known/oauth-protected-resource";
    expect((await authoring.request(`${origin}${metadata}/mcp`, {}, env)).status).toBe(404);
    const own = `${origin}${metadata}/a/${artifact}/mcp`;
    expect((await artifactMcp.request(own, {}, env)).status).toBe(404);
  });
});

test("an OAuth access token is no credential on /api", async () => {
  const oauthToken = `${actor.id}:grant:secret`;
  const answer = await http.request(
    `${origin}/api/artifacts`,
    { headers: { Authorization: `Bearer ${oauthToken}` } },
    env,
  );
  expect(answer.status).toBe(401);
  expect(asked).toEqual([]);
});

test("every credential is judged again after the body, only where asked", async () => {
  const auth = { presented: "session" } as never;
  expect(await recheckAfterBody(auth, ended)).toBe(auth);
  const answer = await recheckAfterBody(auth, ended, true);
  expect(answer instanceof Response && answer.status).toBe(401);
});

test("no invitation mail is offered, though a sender is bound", async () => {
  const IDENTITY = { mailEnabled: async () => true };
  expect(await canSendEmail(environment({ IDENTITY }))).toBe(false);
  expect(await canSendEmail(environment({ IDENTITY, MANAGED_ORGANIZATION_ID: undefined }))).toBe(
    true,
  );
});

test("a form whose session ended while it arrived is refused only on an organization's workspace", async () => {
  const app = new Hono<HostEnv>();
  app.post("/", async (c) => c.text((await csrfRefusal(c, await csrfToken(c))) ?? "accepted"));
  const submit = async (on: Env) => {
    const answer = await app.request(
      `${origin}/`,
      {
        method: "POST",
        headers: { Origin: origin, Cookie: `__Host-bricole_session=${secret}` },
      },
      on,
    );
    return answer.text();
  };
  expect(await submit(env)).toBe("token");
  answers["actorForSession"] = () => actor;
  expect(await submit(env)).toBe("accepted");
  asked = [];
  expect(await submit(environment({ MANAGED_ORGANIZATION_ID: undefined }))).toBe("accepted");
  expect(asked).toEqual([]);
});

test("an HTTP tool call whose token ends while its arguments arrive runs nothing", async () => {
  let reads = 0;
  answers["actorForToken"] = () => (reads++ === 0 ? token : undefined);
  const answer = await artifactMcp.request(
    `${origin}/a/${artifact}/tools/save`,
    { method: "POST", headers: { Authorization: `Bearer ${pat}` } },
    env,
  );
  expect(answer.status).toBe(401);
  expect(asked).toEqual(["actorForToken", "actorForToken"]);
});

test("an agent's event stream carries an end, so an idle one closes", async () => {
  const tokenEnd = new Date(Date.now() + 15000).toISOString();
  answers["actorForToken"] = () => ({ ...token, tokenEnd });
  let sent: { expiresAt?: string } = {};
  const holder = {
    idFromName: () => ({}),
    get: () => ({
      fetch: async (request: Request) => {
        sent = JSON.parse(request.headers.get("bricole-subscriber") ?? "{}") as typeof sent;
        return Response.json({ error: "live-off" }, { status: 409 });
      },
    }),
  };
  const open = (settings: Record<string, unknown>) =>
    agentEvents.request(
      `${origin}/a/${artifact}/events`,
      { headers: { Authorization: `Bearer ${pat}`, Upgrade: "websocket" } },
      environment({ ARTIFACTS: holder, ...settings }),
    );
  await open({});
  expect(sent.expiresAt).toBe(tokenEnd);
  await open({ MANAGED_ORGANIZATION_ID: undefined });
  expect(sent.expiresAt).toBeUndefined();
});
