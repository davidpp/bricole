import { expect, test } from "bun:test";
import { signOut } from "./sign-out";

const origin = "https://host.example";
const url = origin + "/auth/sign-out";
const Cookie = "__Host-bricole_session=" + "a".repeat(43);

test("only the workspace's native POST can end a session, never a bearer request", async () => {
  const env = {} as Env;
  for (const headers of [
    {},
    { Origin: "null" },
    { Origin: origin + ".invalid" },
    { Origin: origin, Authorization: "Bearer invalid" },
  ]) {
    const answer = await signOut.request(
      url,
      { method: "POST", headers: { ...headers, Cookie } },
      env,
    );
    expect(answer.status).toBe(403);
    expect(answer.headers.has("Set-Cookie")).toBe(false);
  }
  expect((await signOut.request(url, { headers: { Cookie } }, env)).status).toBe(404);
  const refused = await signOut.request(
    url + "?next=https://other.example",
    {
      method: "POST",
      headers: { Origin: origin, Cookie },
    },
    env,
  );
  expect(refused.status).toBe(403);
  expect(refused.headers.has("Location")).toBe(false);
});

test("an absent session still expires the cookie and lands on a stable sign-in choice", async () => {
  const answer = await signOut.request(
    url,
    { method: "POST", headers: { Origin: origin } },
    {} as Env,
  );
  expect(answer.status).toBe(303);
  expect(answer.headers.get("Set-Cookie")).toContain("__Host-bricole_session=; Max-Age=0");
  expect(answer.headers.get("Location")).toBe("/auth/signed-out");
  const landing = await signOut.request(origin + "/auth/signed-out?next=//other.example");
  expect(landing.status).toBe(200);
  expect(landing.headers.has("Set-Cookie")).toBe(false);
  const page = await landing.text();
  expect(page).toContain('href="/auth/sign-in?next=%2F"');
  expect(page).not.toContain("other.example");
});

test("a directory outage preserves the cookie for retry and never reports success", async () => {
  const answer = await signOut.request(
    url,
    { method: "POST", headers: { Origin: origin, Cookie } },
    {
      DIRECTORY: {
        idFromName: () => ({}),
        get: () => ({
          endSession() {
            throw new Error("unavailable");
          },
        }),
      },
    } as unknown as Env,
  );
  expect(answer.status).toBe(503);
  expect(answer.headers.has("Set-Cookie")).toBe(false);
  expect(await answer.text()).toContain("Couldn’t confirm sign-out");
});
