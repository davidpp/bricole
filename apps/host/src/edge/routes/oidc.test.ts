import { describe, expect, spyOn, test } from "bun:test";
import { oidcRoutes } from "./oidc";

const host = "https://host.example";
const authorize = "https://idp.example/authorize?client_id=bricole&state=s1";
const state = "better-auth.state=s1.signature";

type Finish = (query: string, state: string, ip: string) => Promise<unknown>;

/** The relay with a stand-in identity Worker; the real one runs in apps/identity/oidc-proof.mjs. */
function call(
  path: string,
  init: {
    provider?: string;
    cookie?: string;
    start?: () => Promise<unknown>;
    finish?: Finish;
    accept?: string;
  } = {},
) {
  const env = {
    SIGN_IN_PROVIDER: init.provider ?? "oidc",
    IDENTITY: {
      startOidc: init.start ?? (async () => ({ status: 200, url: authorize, state })),
      finishOidc: init.finish ?? (async () => ({ status: 400, error: "state_mismatch" })),
    },
  };
  return oidcRoutes.request(
    `${host}${path}`,
    {
      headers: {
        Accept: init.accept ?? "text/html",
        ...(init.cookie ? { Cookie: init.cookie } : {}),
      },
    },
    env as unknown as Env,
  );
}

const flowCookie = (answer: Response) =>
  answer.headers.getSetCookie().find((line) => line.startsWith("__Host-bricole_oidc="));
const flowFor = (next: string) =>
  `__Host-bricole_oidc=${encodeURIComponent(new URLSearchParams({ next, state }).toString())}`;

describe("/auth/oidc", () => {
  test.each(["email", "access", ""])("is not found when the provider is %p", async (provider) => {
    expect((await call("/", { provider })).status).toBe(404);
    expect((await call("/callback/oidc", { provider })).status).toBe(404);
  });

  test("sends the browser to the IdP and keeps next and the state in one Lax cookie", async () => {
    const answer = await call("/?next=%2Fa%2Fart_x");
    expect(answer.status).toBe(302);
    expect(answer.headers.get("Location")).toBe(authorize);
    const cookie = flowCookie(answer)!;
    expect(cookie).toMatch(/; Max-Age=600/);
    expect(cookie).toMatch(/; Path=\//);
    expect(cookie).toMatch(/; HttpOnly/);
    expect(cookie).toMatch(/; Secure/);
    expect(cookie).toMatch(/; SameSite=Lax/);
    const saved = new URLSearchParams(
      decodeURIComponent(cookie.split(";")[0]!.split("=").slice(1).join("=")),
    );
    expect(saved.get("next")).toBe("/a/art_x");
    expect(saved.get("state")).toBe(state);
  });

  test("keeps a long OAuth return path, and gives way to the home page past what a cookie holds", async () => {
    const consent = `/oauth/authorize?${new URLSearchParams({ client_id: `https://client.example/${"c".repeat(200)}`, redirect_uri: "http://127.0.0.1:33418/callback", scope: "mcp", state: "s".repeat(64), code_challenge: "x".repeat(43), code_challenge_method: "S256", resource: "https://host.example/mcp" })}`;
    const kept = flowCookie(await call(`/?next=${encodeURIComponent(consent)}`))!;
    expect(kept.length).toBeLessThan(4096);
    expect(decodeURIComponent(decodeURIComponent(kept))).toContain(consent);
    const long = `/a/art_x?q=${"x".repeat(5000)}`;
    const cut = flowCookie(await call(`/?next=${encodeURIComponent(long)}`))!;
    expect(cut.length).toBeLessThan(4096);
    expect(decodeURIComponent(cut)).toContain("next=%2F&");
  });

  test("keeps only a same-origin next", async () => {
    const cookie = flowCookie(await call("/?next=https%3A%2F%2Fevil.example%2F"))!;
    expect(decodeURIComponent(cookie)).toContain("next=%2F&");
  });

  test.each([
    ["answers an error", async () => ({ status: 503 })],
    ["throws", async () => Promise.reject(new Error("down"))],
  ])("is unavailable, with no cookie, when the identity Worker %s", async (_, start) => {
    const logged = spyOn(console, "error").mockImplementation(() => {});
    try {
      const answer = await call("/", { start });
      expect(answer.status).toBe(503);
      expect(flowCookie(answer)).toBeUndefined();
    } finally {
      logged.mockRestore();
    }
  });
});

describe("/auth/oidc/callback/oidc", () => {
  test("refuses a callback without the flow cookie and never asks the identity Worker", async () => {
    let asked = false;
    const answer = await call("/callback/oidc?code=c&state=s1", {
      finish: async () => {
        asked = true;
        return { status: 200 };
      },
    });
    expect(answer.status).toBe(400);
    expect(asked).toBe(false);
    expect(await answer.text()).toContain("Sign-in didn’t go through");
  });

  test("relays the IdP's query and only the saved state, and clears the flow on a refusal", async () => {
    const seen: unknown[] = [];
    const warned = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const answer = await call("/callback/oidc?code=c&state=s2&iss=https%3A%2F%2Fidp.example", {
        cookie: `${flowFor("/a/art_x")}; other=1`,
        accept: "application/json",
        finish: async (...args) => {
          seen.push(...args.slice(0, 2));
          return { status: 400, error: "state_security_mismatch" };
        },
      });
      expect(seen).toEqual(["?code=c&state=s2&iss=https%3A%2F%2Fidp.example", state]);
      expect(answer.status).toBe(400);
      expect(((await answer.json()) as { error: string }).error).toBe("invalid-request");
      const cleared = flowCookie(answer)!;
      expect(cleared).toMatch(/Max-Age=0/);
      expect(
        answer.headers.getSetCookie().some((line) => line.startsWith("__Host-bricole_session=")),
      ).toBe(false);
    } finally {
      warned.mockRestore();
    }
  });

  test("names only a well-formed error code from the identity Worker", async () => {
    const warned = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const answer = await call("/callback/oidc?code=c&state=s1", {
        cookie: flowFor("/"),
        accept: "application/json",
        finish: async () => ({ status: 400, error: "x\nInjected: <b>" }),
      });
      expect(((await answer.json()) as { message: string }).message).toContain("(invalid)");
    } finally {
      warned.mockRestore();
    }
  });

  test.each([
    ["answers unavailable", async () => ({ status: 503, error: "oidc_unconfigured" })],
    ["throws", async () => Promise.reject(new Error("down"))],
  ])("is unavailable when the identity Worker %s", async (_, finish) => {
    const quiet = [spyOn(console, "error"), spyOn(console, "warn")].map((spy) =>
      spy.mockImplementation(() => {}),
    );
    try {
      const answer = await call("/callback/oidc?code=c&state=s1", {
        cookie: flowFor("/"),
        finish: finish as Finish,
      });
      expect(answer.status).toBe(503);
      expect(flowCookie(answer)).toMatch(/Max-Age=0/);
    } finally {
      for (const spy of quiet) spy.mockRestore();
    }
  });
});
