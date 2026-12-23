import { expect, test, spyOn } from "bun:test";
import { Hono } from "hono";
import type { HostEnv } from "../edge/env";
import { oidcRoutes } from "../edge/routes/oidc";
import { authOrigin } from "./broker";
import { allowStart, brokerFlow, type BrokerAction } from "./broker-store";
import { googleIssuer, type GoogleProof, type Workspace } from "./google";

const auth = "https://auth.sites.example";
const team = "https://team.sites.example";
const other = "https://other.sites.example";
const start = "/auth/oidc";
const callback = start + "/callback/oidc";
const next = "/settings?tab=profile";
const workspace = { slug: "team", id: "a".repeat(24), owner: false, creator: false };
const proof: GoogleProof = {
  issuer: googleIssuer,
  subject: "member-123",
  email: "sam@example.com",
  emailVerified: true,
  hostedDomain: "example.com",
};

const router = new Hono<HostEnv>().route(start, oidcRoutes);

function memory() {
  const rows = new Map<string, unknown>();
  const storage = {
    kv: {
      get: (key: string) => rows.get(key),
      put: (key: string, value: unknown) => rows.set(key, value),
      delete: (key: string) => rows.delete(key),
      list: ({ start: first, end, limit }: SyncKvListOptions) =>
        [...rows].filter(([key]) => key >= first! && key < end!).slice(0, limit),
    },
    transactionSync: <T>(run: () => T) => run(),
  } as unknown as DurableObjectStorage;
  return { rows, storage, broker: (action: BrokerAction) => brokerFlow(storage, action) };
}

function cookie(response: Response, name: string) {
  const line = response.headers
    .getSetCookie()
    .find((row) => row.startsWith("__Host-bricole_" + name + "="))!;
  expect(line).toMatch(/; Path=\//);
  expect(line).toMatch(/; Secure/);
  expect(line).toMatch(/; HttpOnly/);
  expect(line).toMatch(/; SameSite=Lax/);
  expect(line).not.toContain("Domain=");
  const pair = line.split(";")[0]!;
  expect(pair).toMatch(/=[A-Za-z0-9_-]{43}$/);
  return pair;
}

function protectedResponse(response: Response) {
  expect(response.headers.get("Cache-Control")).toContain("no-store");
  expect(response.headers.get("Content-Security-Policy")).toContain("frame-ancestors 'none'");
  return response;
}

function setup(signOutHost?: { status: string; ownerIssuer: string; unavailable?: boolean }) {
  const { rows, storage, broker } = memory();
  const finishCalls: string[][] = [];
  const admissions: GoogleProof[] = [];
  const links: unknown[][] = [];
  const config: {
    workspaces: Workspace[];
    target: (url: URL) => void;
    result: unknown;
  } = { workspaces: [workspace], target: () => {}, result: { status: 200, ...proof } };
  let starts = 0;
  const shared = {
    MANAGED_GOOGLE: "auth.sites.example",
    MANAGED_DOMAIN: "sites.example",
    GOOGLE_IDENTITY: {
      async startOidc() {
        const state = "state" + ++starts;
        const target = new URL("/o/oauth2/v2/auth", googleIssuer);
        target.search = new URLSearchParams({
          redirect_uri: auth + callback,
          state,
          response_type: "code",
          client_id: "example",
          nonce: "example",
          code_challenge: "challenge",
          code_challenge_method: "S256",
        }).toString();
        config.target(target);
        return {
          url: target.href,
          state: "better-auth.state=" + state + ".signature",
          status: 200,
        };
      },
      async finishOidc(...args: string[]) {
        finishCalls.push(args);
        return config.result;
      },
    },
    HOST_REGISTRY: {
      idFromName: () => ({}),
      get: () => ({
        lookup: () => signOutHost && { ...workspace, ...signOutHost, ownerSubject: proof.subject },
        broker: (action: BrokerAction) => {
          if (signOutHost?.unavailable && "take" in action && action.take === "identity")
            throw new Error("unavailable");
          return broker(action);
        },
        allowStart: (client: string, id?: string) => allowStart(storage, client, id),
        discover: () => config.workspaces,
        admit: (id: string, claims: GoogleProof) => {
          admissions.push(claims);
          return config.workspaces.find((site) => site.id === id);
        },
      }),
    },
    DIRECTORY: {
      idFromName: () => ({}),
      get: () => ({
        async linkAccess(...args: unknown[]) {
          links.push(args);
          return { id: "member" };
        },
        async startSession() {
          return { ok: true };
        },
      }),
    },
  };
  const central = async (path: string, init: RequestInit = {}) =>
    protectedResponse(await authOrigin(new Request(auth + path, init), shared as unknown as Env));
  const tenant = async (path: string, headers: Record<string, string> = {}, origin = team) =>
    protectedResponse(
      await router.request(
        origin + path,
        { headers },
        {
          ...shared,
          MANAGED_HOST_ID: origin === team ? workspace.id : "b".repeat(24),
          HOST_DOMAIN: new URL(origin).host,
          MANAGED_OWNER_SUBJECT: "owner",
          SIGN_IN_PROVIDER: "oidc",
          MANAGED_GOOGLE_HOST: true,
        },
      ),
    );
  const post = (flow: string, origin = team) =>
    central(start, {
      method: "POST",
      headers: { Origin: origin },
      body: new URLSearchParams({ flow }),
    });
  async function form(path = next) {
    const response = await tenant(start + "?next=" + encodeURIComponent(path));
    expect(response.status).toBe(200);
    expect(response.headers.get("Referrer-Policy")).toBe("strict-origin");
    const html = await response.text();
    expect(html).toContain('method="post" action="' + auth + start + '"');
    expect(html).toMatch(/<noscript><button[^>]+type="submit"/);
    expect(html).not.toContain(next);
    const nonce = /<script nonce="([^"]+)"/.exec(html)![1]!;
    expect(response.headers.get("Content-Security-Policy")).toContain(
      "script-src 'nonce-" + nonce + "'",
    );
    expect(response.headers.get("Content-Security-Policy")).toContain("form-action 'self' " + auth);
    return {
      flow: /name="flow" value="([^"]+)"/.exec(html)![1]!,
      browser: cookie(response, "tenant"),
    };
  }
  async function begin(path = next) {
    const { browser, flow } = await form(path);
    const response = await post(flow);
    expect(response.status).toBe(303);
    expect(response.headers.get("Location")).not.toContain(flow);
    return { browser, flow, google: cookie(response, "google") };
  }
  const finish = (google: string, query = "code=ok&state=state1") =>
    central(callback + "?" + query, { headers: { Cookie: google } });
  const redeem = (browser: string, origin = team) => tenant(callback, { Cookie: browser }, origin);
  return {
    rows,
    config,
    finishCalls,
    starts: () => starts,
    admissions,
    links,
    central,
    tenant,
    post,
    form,
    begin,
    finish,
    redeem,
  };
}

test("only the two originating cookies can complete a login, once, with fresh admission", async () => {
  const s = setup();
  const { browser, flow, google } = await s.begin();
  const stored = JSON.stringify([...s.rows]);
  for (const secret of [flow, browser.split("=")[1]!, google.split("=")[1]!])
    expect(stored).not.toContain(secret);
  expect((await s.post(flow)).status).toBe(400);
  expect((await s.finish(browser)).status).toBe(400);
  expect((await s.redeem(browser)).status).toBe(400);
  const callbackResponses = await Promise.all([s.finish(google), s.finish(google)]);
  expect(callbackResponses.map((r) => r.status).toSorted()).toEqual([303, 400]);
  const redirect = callbackResponses.find((r) => r.status === 303)!;
  expect(redirect.headers.get("Referrer-Policy")).toBe("no-referrer");
  expect(redirect.headers.get("Location")).toBe(team + callback);
  expect(redirect.headers.get("Set-Cookie")).toContain("Max-Age=0");
  expect(s.finishCalls).toEqual([
    ["?code=ok&state=state1", "better-auth.state=state1.signature", "127.0.0.1"],
  ]);
  expect((await s.redeem(google)).status).toBe(400);
  expect((await s.redeem((await s.form()).browser)).status).toBe(400);
  expect((await s.tenant(callback + "?code=ok", { Cookie: browser })).status).toBe(400);
  const handoffs = await Promise.all([s.redeem(browser), s.redeem(browser)]);
  expect(handoffs.map((r) => r.status).toSorted()).toEqual([303, 400]);
  const signed = handoffs.find((r) => r.status === 303)!;
  expect(signed.headers.get("Location")).toBe(next);
  cookie(signed, "session");
  expect(s.admissions).toEqual([proof, proof]);
  expect(s.links).toHaveLength(1);
});

test("a tenant start cannot be forwarded or submitted from another origin", async () => {
  const s = setup();
  for (const origin of ["null", "", other, auth, team + ".invalid"]) {
    const { flow } = await s.form();
    expect((await s.post(flow, origin)).status).toBe(400);
  }
  const { flow } = await s.form();
  expect((await s.central(start + "?flow=" + flow)).status).toBe(400);
  for (const body of ["flow=" + flow + "&flow=" + flow, "flow=" + "a".repeat(200)])
    expect(
      (
        await s.central(start, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: team },
          body,
        })
      ).status,
    ).toBe(400);
  expect((await s.tenant(start, { Host: "other.sites.example" })).status).toBe(400);
  expect((await s.central(start, { headers: { Authorization: "Bearer wrong" } })).status).toBe(400);
  expect((await s.central(start, { headers: { Host: "team.sites.example" } })).status).toBe(400);
});

test("an invalid browser handoff offers the chooser without reusing the form", async () => {
  const s = setup();
  const response = await s.central(start, {
    method: "POST",
    headers: { Accept: "text/html", Origin: team },
    body: new URLSearchParams({ flow: "expired" }),
  });
  expect(response.status).toBe(400);
  expect(await response.text()).toContain('href="' + auth + '/workspaces"');
  expect(s.starts()).toBe(0);
});

test("mismatched, ambiguous and unsuccessful callbacks end the flow before exchange", async () => {
  for (const query of [
    "code=ok",
    "state=state1",
    "state=state2&code=ok",
    "state=state1&code=ok&state=state2",
    "state=state1&code=ok&code=other",
    "state=state1&code=ok&iss=other",
    "state=state1&code=ok&error=access_denied",
  ]) {
    const s = setup();
    const { google } = await s.begin();
    expect((await s.finish(google, query)).status).toBe(400);
    expect((await s.finish(google)).status).toBe(400);
    expect(s.finishCalls).toHaveLength(0);
  }
});

test("a copied cookie never works at a different tenant, and a revoked admission stops redemption", async () => {
  for (const changed of ["tenant", "admission", "slug"]) {
    const s = setup();
    const { browser, google } = await s.begin();
    expect((await s.finish(google)).status).toBe(303);
    if (changed === "admission") s.config.workspaces = [];
    if (changed === "slug") s.config.workspaces = [{ ...workspace, slug: "other" }];
    expect((await s.redeem(browser, changed === "tenant" ? other : team)).status).toBe(
      changed === "tenant" ? 400 : 403,
    );
    s.config.workspaces = [workspace];
    expect((await s.redeem(browser)).status).toBe(400);
    expect(s.links).toHaveLength(0);
  }
});

test("a bad return path falls back to home and cannot be replaced during the exchange", async () => {
  for (const path of [
    "//evil.example",
    "/\\evil.example",
    "/.//evil.example",
    "/a?" + "x".repeat(8192),
  ]) {
    const s = setup();
    const { browser, google } = await s.begin(path);
    const redirect = await s.finish(google, "code=ok&state=state1&next=/elsewhere");
    expect(redirect.headers.get("Location")).toBe(team + callback);
    expect((await s.redeem(browser)).headers.get("Location")).toBe("/");
  }
});

test("a misdirected provider, a changed callback or an incomplete authorization URL cannot start Google", async () => {
  for (const change of [
    (url: URL) => {
      url.host = "accounts.google.com.invalid";
    },
    (url: URL) => {
      url.protocol = "http:";
    },
    (url: URL) => {
      url.pathname = "/other";
    },
    (url: URL) => url.searchParams.delete("nonce"),
    (url: URL) => url.searchParams.set("code_challenge_method", "plain"),
    (url: URL) => url.searchParams.set("redirect_uri", other + callback),
    (url: URL) => url.searchParams.append("state", "again"),
  ]) {
    const s = setup();
    s.config.target = change;
    const answer = await s.central("/");
    expect(answer.status).toBe(503);
    expect(answer.headers.has("Location")).toBe(false);
    expect(answer.headers.has("Set-Cookie")).toBe(false);
  }
});

test("bad proofs and providers never reach admission or establish a session", async () => {
  for (const result of [
    { status: 400, error: "wrong_state" },
    { status: 503, error: "internal" },
    { status: 200, ...proof, issuer: "other" },
    { status: 200, ...proof, emailVerified: false },
    { status: 200, ...proof, subject: "" },
    { status: 200, ...proof, email: "not an address" },
  ]) {
    const s = setup();
    s.config.result = result;
    const { google, browser } = await s.begin();
    const answer = await s.finish(google);
    expect(answer.status).toBeGreaterThanOrEqual(400);
    expect(answer.headers.has("Location")).toBe(false);
    expect((await s.redeem(browser)).status).toBe(400);
    expect(s.admissions).toHaveLength(0);
    expect(s.links).toHaveLength(0);
  }
});

test("discovery sends one workspace through the normal handoff and lets people choose with zero or many", async () => {
  const s = setup();
  const google = cookie(await s.central("/"), "google");
  const done = await s.finish(google);
  expect(done.status).toBe(303);
  expect(done.headers.get("Location")).toBe("/");
  const identity = cookie(done, "identity");
  expect(JSON.stringify([...s.rows])).not.toContain(identity.split("=")[1]!);
  expect((await s.finish(google)).status).toBe(400);
  const visit = (path = "/") => s.central(path, { headers: { Cookie: identity } });
  expect((await visit()).headers.get("Location")).toBe(team + start);
  expect(await (await visit("/workspaces")).text()).toContain(team + start);
  s.config.workspaces = [];
  expect(await (await visit()).text()).toContain(proof.subject);
  s.config.workspaces = [workspace, { ...workspace, slug: "other", id: "b".repeat(24) }];
  const html = await (await visit()).text();
  expect(html).toContain(team + start);
  expect(html).toContain(other + start);
  expect(s.links).toHaveLength(0);
  expect(s.starts()).toBe(1);
});

test("a remembered Google identity never replaces origin, admission or the single-use tenant cookie", async () => {
  const s = setup();
  const first = await s.begin();
  const identity = cookie(await s.finish(first.google), "identity");
  const post = (flow: string, origin = team) =>
    s.central(start, {
      method: "POST",
      body: new URLSearchParams({ flow }),
      headers: { Cookie: identity, Origin: origin },
    });
  expect((await post((await s.form()).flow, other)).status).toBe(400);
  const { flow, browser } = await s.form();
  const answer = await post(flow);
  expect(answer.headers.get("Location")).toBe(team + callback);
  expect((await post(flow)).status).toBe(400);
  expect((await s.redeem(identity)).status).toBe(400);
  expect((await s.redeem(browser)).headers.get("Location")).toBe(next);
  expect((await s.redeem(browser)).status).toBe(400);
  const second = await s.form();
  expect((await post(second.flow)).status).toBe(303);
  s.config.workspaces = [];
  expect((await s.redeem(second.browser)).status).toBe(403);
  expect((await post((await s.form()).flow)).status).toBe(403);
  expect(s.starts()).toBe(1);
  expect(s.links).toHaveLength(1);
});

test("broker sign-out needs the exact, active Google workspace and a successful revocation", async () => {
  for (const host of [
    { status: "active", ownerIssuer: "https://access.example" },
    { status: "suspended", ownerIssuer: googleIssuer },
    { status: "active", ownerIssuer: googleIssuer, unavailable: true },
  ]) {
    const s = setup(host);
    const Cookie = cookie(await s.finish(cookie(await s.central("/"), "google")), "identity");
    const submit = (Origin: string) =>
      s.central("/auth/sign-out", { method: "POST", headers: { Cookie, Origin } });
    for (const origin of [other, team + ":443", team + "/", auth, "http://team.sites.example"])
      expect((await submit(origin)).status).toBe(403);
    const answer = await submit(team);
    expect(answer.status).toBe(host.unavailable ? 503 : 403);
    expect(answer.headers.has("Set-Cookie")).toBe(false);
    expect(answer.headers.has("Location")).toBe(false);
    expect((await s.central("/", { headers: { Cookie } })).headers.get("Location")).toBe(
      team + start,
    );
  }
});

test("account reset requires the auth origin and revokes the remembered identity", async () => {
  const s = setup();
  const done = await s.finish(cookie(await s.central("/workspaces"), "google"));
  expect(done.headers.get("Location")).toBe("/workspaces");
  const Cookie = cookie(done, "identity");
  const reset = (Origin: string) =>
    s.central("/forget", { method: "POST", headers: { Cookie, Origin } });
  expect((await reset(team)).status).toBe(403);
  expect((await s.central("/", { headers: { Cookie } })).headers.get("Location")).toBe(
    team + start,
  );
  const answer = await reset(auth);
  expect(answer.headers.get("Set-Cookie")).toContain("Max-Age=0");
  cookie(await s.central("/", { headers: { Cookie } }), "google");
  expect(s.starts()).toBe(2);
});

test("using the chooser does not renew a remembered identity", async () => {
  const time = spyOn(Date, "now").mockReturnValue(1700000000000);
  try {
    const s = setup();
    const Cookie = cookie(await s.finish(cookie(await s.central("/"), "google")), "identity");
    const visit = () => s.central("/", { headers: { Cookie } });
    time.mockReturnValue(1700000599000);
    expect((await visit()).headers.get("Location")).toBe(team + start);
    time.mockReturnValue(1700000600000);
    cookie(await visit(), "google");
  } finally {
    time.mockRestore();
  }
});

test("expired state is refused on every leg and stale records are reaped on later starts", async () => {
  const time = spyOn(Date, "now");
  let now = 1700000000000;
  time.mockImplementation(() => now);
  try {
    const s = setup();
    const old = await s.form();
    now += 90000;
    await s.form();
    expect([...s.rows.values()].filter((row) => typeof row === "object")).toHaveLength(1);
    expect((await s.post(old.flow)).status).toBe(400);
    const first = await s.begin();
    now += 600000;
    expect((await s.finish(first.google)).status).toBe(400);
    expect(s.finishCalls).toHaveLength(0);
    const second = await s.begin();
    expect((await s.finish(second.google, "code=ok&state=state2")).status).toBe(303);
    now += 60000;
    expect((await s.redeem(second.browser)).status).toBe(400);
    expect(s.links).toHaveLength(0);
  } finally {
    time.mockRestore();
  }
});

test("the client limit precedes storage and discovery, not a callback already in flight", async () => {
  const time = spyOn(Date, "now").mockReturnValue(1700000000000);
  try {
    const s = setup();
    const pending = await s.form();
    for (let i = 1; i < 30; i++) expect((await s.tenant(start)).status).toBe(200);
    const size = s.rows.size;
    const denied = await s.tenant(start);
    expect(denied.status).toBe(503);
    expect(denied.headers.get("Retry-After")).toBe("60");
    expect(denied.headers.has("Set-Cookie")).toBe(false);
    expect((await s.central("/")).status).toBe(503);
    expect(s.starts()).toBe(0);
    expect(s.rows.size).toBe(size);
    expect((await s.post(pending.flow)).status).toBe(303);
    const stale = [...s.rows.keys()].filter((k) => k.startsWith("broker:starts:"));
    time.mockReturnValue(1700000060000);
    expect((await s.central(start)).status).toBe(303);
    expect(stale.some((key) => s.rows.has(key))).toBe(false);
  } finally {
    time.mockRestore();
  }
});

test("a flood on one workspace leaves room for another workspace and the chooser", async () => {
  const time = spyOn(Date, "now").mockReturnValue(1700000000000);
  try {
    const s = setup();
    for (let i = 1; i <= 80; i++) {
      const headers = { "CF-Connecting-IP": "192.0.2." + i };
      expect((await s.tenant(start, headers)).status).toBe(200);
    }
    expect((await s.tenant(start)).status).toBe(503);
    expect((await s.tenant(start, {}, other)).status).toBe(200);
    expect((await s.central("/")).status).toBe(303);
    expect(JSON.stringify([...s.rows])).not.toContain("192.0.2.");
  } finally {
    time.mockRestore();
  }
});

test("organization exchanges do not share a workspace-wide lockout", () => {
  const { storage } = memory();
  const id = "a".repeat(24);
  for (const key of ["a", "b", "c"]) {
    for (let n = 0; n < 30; n++) expect(allowStart(storage, key.repeat(64), id, true)).toBe(true);
    expect(allowStart(storage, key.repeat(64), id, true)).toBe(false);
  }
  expect(allowStart(storage, "d".repeat(64), id, true)).toBe(true);
  expect(allowStart(storage, "a".repeat(64), "b".repeat(24), true)).toBe(true);
});

test("several busy origins cannot exhaust another workspace's handoffs", () => {
  const time = spyOn(Date, "now");
  const { storage, broker } = memory();
  let issued = 0;
  const key = () => issued.toString(16).padStart(64, "0");
  const startFlow = (id?: string) => {
    issued++;
    const digest = key();
    if (!allowStart(storage, digest, id)) return false;
    const tenant = id
      ? {
          id,
          host: id + ".sites.example",
          cookie: digest,
          next: "/",
          deadline: Date.now() + 600000,
        }
      : undefined;
    return !!broker({
      digest,
      put: { stage: "google", state: "state", stateCookie: "cookie", tenant },
    });
  };
  try {
    // Nine minutes at the limit leaves 2,160 unexpired records on three origins.
    for (let minute = 0; minute < 9; minute++) {
      time.mockReturnValue(1700000000000 + minute * 60000);
      for (const id of [undefined, "a".repeat(24), "b".repeat(24)]) {
        for (let i = 0; i < 80; i++) expect(startFlow(id)).toBe(true);
        expect(startFlow(id)).toBe(false);
      }
    }
    expect(startFlow("c".repeat(24))).toBe(true);
    expect(broker({ take: "google", digest: key() })?.stage).toBe("google");
  } finally {
    time.mockRestore();
  }
});
