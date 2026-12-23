import { describe, expect, test } from "bun:test";
import { emailRoutes } from "./email";
import { safeNext, session } from "./session";

describe("safeNext", () => {
  test.each([
    ["/a/art_abcdefghijklmnopqrstuvwxyz", "/a/art_abcdefghijklmnopqrstuvwxyz"],
    ["/api?x=1", "/api?x=1"],
    ["/a/../api", "/api"],
  ])("keeps the same-origin path %s", (next, expected) => {
    expect(safeNext(next, "/")).toBe(expected);
  });

  test.each([
    undefined,
    "",
    "https://evil.example/",
    "//evil.example/",
    "/\\evil.example/",
    "\\\\evil.example",
    "javascript:alert(1)",
    "/\tevil",
    "a/relative",
    "/.//evil.example",
    "/a/..//evil.example",
    "/%2e//evil.example",
  ])("sends %p to the fallback instead", (next) => {
    expect(safeNext(next, "/")).toBe("/");
  });
});

const local = "http://localhost:8787";
const deployed = "https://host.example";

/** A route on a host naming `provider`, with /auth/dev on; nothing here reaches the directory. */
function call(
  routes: typeof session,
  url: string,
  provider: string | undefined,
  accept = "application/json",
  init: { method?: string; devSignIn?: boolean } = {},
) {
  const env = { ACCESS_TEAM_DOMAIN: "", ACCESS_AUD: "" } as Record<string, string>;
  if (init.devSignIn !== false) env["DEV_SIGNIN"] = "1";
  if (provider !== undefined) env["SIGN_IN_PROVIDER"] = provider;
  const { host, origin } = new URL(url);
  const post = init.method === "POST";
  return routes.request(
    url,
    {
      method: init.method ?? "GET",
      headers: {
        Accept: accept,
        Host: host,
        ...(post ? { Origin: origin, "Content-Type": "application/x-www-form-urlencoded" } : {}),
      },
      ...(post ? { body: "email=reader%40example.test&otp=123456" } : {}),
    },
    env as unknown as Env,
  );
}

describe("/auth/sign-in", () => {
  test("managed Google navigation goes directly to the handoff with the local destination", async () => {
    const page = await session.request(
      deployed + "/auth/sign-in?next=%2Fsettings",
      { headers: { Accept: "text/html" } },
      { MANAGED_GOOGLE_HOST: true, SIGN_IN_PROVIDER: "oidc" } as Env,
    );
    expect(page.status).toBe(303);
    expect(page.headers.get("Location")).toBe("/auth/oidc?next=%2Fsettings");
  });
  test.each(["email", "access"])("sends the browser to /auth/%s", async (provider) => {
    const answer = await call(session, `${deployed}/auth/sign-in?next=%2Fa`, provider, "text/html");
    expect(answer.status).toBe(303);
    expect(answer.headers.get("Location")).toBe(`/auth/${provider}?next=%2Fa`);
  });

  test.each([
    ["unset", undefined],
    ["unknown", "saml"],
  ])("offers no sign-in when the provider is %s", async (_, provider) => {
    const answer = await call(session, `${deployed}/auth/sign-in`, provider);
    expect(answer.status).toBe(401);
    expect(((await answer.json()) as { message: string }).message).toContain("SIGN_IN_PROVIDER");
    const page = await call(session, `${deployed}/auth/sign-in`, provider, "text/html");
    expect(page.status).toBe(401);
    expect(await page.text()).toContain("Sign-in isn’t set up on this site");
  });

  test("points a local host without a provider at /auth/dev", async () => {
    const answer = await call(session, `${local}/auth/sign-in`, undefined);
    expect(answer.status).toBe(401);
    expect(((await answer.json()) as { message: string }).message).toContain("/auth/dev");
  });
});

describe("each provider's routes answer only on its host", () => {
  test.each(["email", "oidc", undefined])("/auth/access is a 404 under %p", async (provider) => {
    expect((await call(session, `${deployed}/auth/access`, provider)).status).toBe(404);
  });

  // emailRoutes is mounted at /auth/email, so its paths here are relative to it: the address
  // form, the code form, the code request and the confirmation.
  const emailEndpoints = [
    ["GET", "/"],
    ["GET", "/code?flow=x"],
    ["POST", "/"],
    ["POST", "/confirm"],
  ] as const;
  test.each(
    ["access", "oidc", undefined].flatMap((provider) =>
      emailEndpoints.map(([method, path]) => [method, path, provider] as const),
    ),
  )("%s /auth/email%s is a 404 under %p", async (method, path, provider) => {
    const answer = await call(emailRoutes, `${deployed}${path}`, provider, "text/html", { method });
    expect(answer.status).toBe(404);
  });

  test("/auth/email answers under email, here that its identity Worker is missing", async () => {
    expect((await call(emailRoutes, `${deployed}/`, "email")).status).toBe(503);
  });
});

describe("/auth/dev does not depend on the provider", () => {
  test.each(["email", "access", "oidc", undefined])(
    "answers on localhost under %p",
    async (provider) => {
      // No ?actor: refused as invalid before any directory call, which a 404 would not be.
      expect((await call(session, `${local}/auth/dev`, provider)).status).toBe(400);
    },
  );

  test.each(["email", "access", undefined])(
    "is a 404 on localhost without DEV_SIGNIN under %p",
    async (provider) => {
      const answer = await call(session, `${local}/auth/dev`, provider, "application/json", {
        devSignIn: false,
      });
      expect(answer.status).toBe(404);
    },
  );

  test.each(["email", "access"])("is a 404 off localhost under %s", async (provider) => {
    expect((await call(session, `${deployed}/auth/dev`, provider)).status).toBe(404);
  });
});
