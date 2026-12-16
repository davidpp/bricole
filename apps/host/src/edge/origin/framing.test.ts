import { expect, test } from "bun:test";
import { app } from "../app";
import { framedByShell } from "./framing";

const shell = "http://localhost:8794";
const host = "art-abcdefghijklmnopqrstuvwxyz.localhost:8794";
const env = { APPS_DOMAIN: "localhost:8794" } as Env;

const policies = (answer: Response) => answer.headers.get("Content-Security-Policy");

test("an answer with no policy of its own gets the shell as its only frame ancestor", async () => {
  const page = new Response("<p>Lunch ordered</p>", {
    status: 200,
    headers: { "Content-Type": "text/html; charset=utf-8", ETag: '"d1"' },
  });
  const framed = framedByShell(page, shell);
  expect(policies(framed)).toBe(`frame-ancestors ${shell}`);
  expect(framed.status).toBe(200);
  expect(framed.headers.get("ETag")).toBe('"d1"');
  expect(await framed.text()).toBe("<p>Lunch ordered</p>");
});

test("a bundle's own policy stays as a separate policy, so its stricter rule still holds", () => {
  const strict = "default-src 'self'; frame-ancestors 'none'";
  const framed = framedByShell(
    new Response("", { headers: { "Content-Security-Policy": strict } }),
    shell,
  );
  expect(policies(framed)).toBe(`${strict}, frame-ancestors ${shell}`);
});

test("the pinned view's policy is left as it is, the shell's after it", () => {
  // The shape object/operations/assets.ts gives revision 1's inert view.
  const pinned = `sandbox allow-same-origin; default-src http://${host}/__bricole/revisions/1/; script-src 'none'; frame-ancestors ${shell}`;
  const framed = framedByShell(
    new Response("", { headers: { "Content-Security-Policy": pinned } }),
    shell,
  );
  expect(policies(framed)).toBe(`${pinned}, frame-ancestors ${shell}`);
});

test("a WebSocket upgrade passes through as the same response", () => {
  const upgrade = { status: 101, webSocket: null } as unknown as Response;
  expect(framedByShell(upgrade, shell)).toBe(upgrade);
});

test("the cookies an answer sets survive the copy, each on its own", () => {
  const answer = new Response(null, { status: 303, headers: { Location: "/" } });
  answer.headers.append("Set-Cookie", "a=1; Path=/; HttpOnly");
  answer.headers.append("Set-Cookie", "b=2; Path=/; HttpOnly");
  const framed = framedByShell(answer, shell);
  expect(framed.status).toBe(303);
  expect(framed.headers.getSetCookie()).toEqual(["a=1; Path=/; HttpOnly", "b=2; Path=/; HttpOnly"]);
});

test("an answer the origin's routes give carries the policy, the handover's refusal included", async () => {
  const signedOut = await app.fetch(
    new Request(`http://${host}/report`, {
      headers: { Host: host, "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "iframe" },
    }),
    env,
    {} as ExecutionContext,
  );
  expect(signedOut.status).toBe(303);
  expect(policies(signedOut)).toBe(`frame-ancestors ${shell}`);

  const enter = await app.fetch(
    new Request(`http://${host}/__bricole/enter`, {
      method: "POST",
      headers: { Host: host, Origin: "http://elsewhere.localhost:8794" },
    }),
    env,
    {} as ExecutionContext,
  );
  expect(enter.status).toBe(403);
  expect(policies(enter)).toBe(`frame-ancestors ${shell}`);
});

test("the shell is HOST_DOMAIN when it is set", async () => {
  const answer = await app.fetch(
    new Request(`https://art-abcdefghijklmnopqrstuvwxyz.apps.example/x`, {
      headers: { Host: "art-abcdefghijklmnopqrstuvwxyz.apps.example" },
    }),
    { APPS_DOMAIN: "apps.example", HOST_DOMAIN: "pew.apps.example" } as Env,
    {} as ExecutionContext,
  );
  expect(policies(answer)).toBe("frame-ancestors https://pew.apps.example");
});
