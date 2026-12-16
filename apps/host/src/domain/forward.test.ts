import { expect, test } from "bun:test";
import {
  ActorId,
  ArtifactId,
  ConnectionId,
  Revision,
  type AppContext,
  type MemberViewer,
} from "@bricole/protocol";
import {
  appCookies,
  forwardHeaders,
  keepsSetCookie,
  responseHeaders,
  type Header,
} from "./forward";

const member: MemberViewer = {
  id: ActorId.parse(`act_${"b".repeat(26)}`),
  label: "Sam Rivera",
  kind: "person",
  role: "contributor",
  actions: ["artifact.read", "data.write"],
};

const context: AppContext = {
  artifact: {
    id: ArtifactId.parse(`art_${"a".repeat(26)}`),
    title: "Week of Nov 23 · draft",
    revision: Revision.parse(4),
  },
  viewer: member,
};

const names = (headers: readonly Header[]) => headers.map(([name]) => name);
const value = (headers: readonly Header[], name: string) => headers.find(([n]) => n === name)?.[1];

test("only allowlisted headers, app cookies and the host's identity reach app code", () => {
  const out = forwardHeaders(
    [
      ["Accept", "text/html"],
      ["Content-Type", "application/json"],
      ["Mcp-Protocol-Version", "2026-07-28"],
      ["Authorization", "Bearer pat_secret"],
      ["Cf-Access-Jwt-Assertion", "eyJ…"],
      ["CF-Connecting-IP", "203.0.113.9"],
      ["X-Forwarded-For", "203.0.113.9"],
      ["Bricole-Viewer-Role", "owner"],
      ["Origin", "https://elsewhere.example"],
      [
        "Cookie",
        "app_theme=dark; __Host-bricole_artifact=secret; __Host-app_cart=3; CF_Authorization=x; __Secure-app_s=1",
      ],
    ],
    context,
  );
  expect(names(out)).toEqual([
    "accept",
    "content-type",
    "mcp-protocol-version",
    "cookie",
    "bricole-artifact-id",
    "bricole-artifact-revision",
    "bricole-artifact-title",
    "bricole-viewer-id",
    "bricole-viewer-kind",
    "bricole-viewer-label",
    "bricole-viewer-role",
    "bricole-viewer-can",
  ]);
  expect(value(out, "cookie")).toBe("__Host-app_cart=3");
  expect(value(out, "bricole-viewer-role")).toBe("contributor");
  expect(value(out, "bricole-viewer-can")).toBe("artifact.read data.write");
  expect(value(out, "bricole-artifact-title")).toBe("Week%20of%20Nov%2023%20%C2%B7%20draft");
});

test("Origin is forwarded only once the host has checked it", () => {
  expect(names(forwardHeaders([["Origin", "https://x.example"]], context))).not.toContain("origin");
  expect(value(forwardHeaders([], context, "https://art-a.apps.example"), "origin")).toBe(
    "https://art-a.apps.example",
  );
});

test("a connected agent's connection travels; the platform's own probe has no viewer", () => {
  const via = { id: ConnectionId.parse(`con_${"c".repeat(26)}`), label: "Claude Code" };
  const delegated = forwardHeaders([], { ...context, viewer: { ...member, via } });
  expect(value(delegated, "bricole-via-label")).toBe("Claude%20Code");
  const probe = forwardHeaders([], { artifact: context.artifact });
  expect(names(probe)).toEqual([
    "bricole-artifact-id",
    "bricole-artifact-revision",
    "bricole-artifact-title",
  ]);
});

test("no app cookie means no Cookie header", () => {
  expect(appCookies("__Host-bricole_artifact=secret; bricole_x=1")).toBeUndefined();
  expect(
    forwardHeaders([["Cookie", "appx=1; capp_y=2"]], context).some(([n]) => n === "cookie"),
  ).toBe(false);
});

test("an app may set only its own cookies, never with Domain", () => {
  expect(keepsSetCookie("__Host-app_ok=1; Path=/; Secure")).toBe(true);
  // A name a page's script could also set with Domain, for every origin under the apps domain.
  expect(keepsSetCookie("app_ok=1; Path=/; HttpOnly")).toBe(false);
  expect(keepsSetCookie("__Secure-app_ok=1; Secure")).toBe(false);
  expect(keepsSetCookie("bricole_x=1")).toBe(false);
  expect(keepsSetCookie("__Host-bricole_session=forged; Path=/")).toBe(false);
  expect(keepsSetCookie("__Host-app_wide=1; Domain=localhost")).toBe(false);
  expect(keepsSetCookie("__Host-app_wide=1; Path=/;  domain=.apps.example")).toBe(false);
  expect(keepsSetCookie("=app_ok")).toBe(false);
});

test("a response keeps every other header and only the Set-Cookies it may set", () => {
  expect(
    responseHeaders([
      ["Content-Type", "text/html"],
      ["Set-Cookie", "__Host-app_ok=1; Path=/; Secure"],
      ["set-cookie", "bricole_x=1"],
      ["Set-Cookie", "__Host-app_wide=1; Domain=localhost"],
    ]),
  ).toEqual([
    ["Content-Type", "text/html"],
    ["Set-Cookie", "__Host-app_ok=1; Path=/; Secure"],
    ["cache-control", "private, no-store"],
  ]);
});

test("an app's own freshness never reaches a browser or a shared cache", () => {
  expect(
    responseHeaders([
      ["Cache-Control", "public, max-age=86400, s-maxage=86400, immutable"],
      ["CACHE-CONTROL", "max-age=60"],
      ["Expires", "Thu, 01 Jan 2099 00:00:00 GMT"],
      ["Pragma", "cache"],
      ["CDN-Cache-Control", "max-age=86400"],
      ["Cloudflare-CDN-Cache-Control", "max-age=86400"],
      ["Surrogate-Control", "max-age=86400"],
      ["ETag", '"week-48"'],
      ["Last-Modified", "Wed, 25 Nov 2026 09:00:00 GMT"],
      ["Vary", "Accept-Language"],
    ]),
  ).toEqual([
    ["ETag", '"week-48"'],
    ["Last-Modified", "Wed, 25 Nov 2026 09:00:00 GMT"],
    ["Vary", "Accept-Language"],
    ["cache-control", "private, no-store"],
  ]);
});

test("a redirect, or an answer that said nothing of caching, is not stored either", () => {
  expect(responseHeaders([["Location", "/week/48"]])).toEqual([
    ["Location", "/week/48"],
    ["cache-control", "private, no-store"],
  ]);
  expect(responseHeaders([])).toEqual([["cache-control", "private, no-store"]]);
});

test("only a Domain attribute named exactly so drops a cookie", () => {
  expect(keepsSetCookie("__Host-app_ok=1; DomainHint=x; Path=/")).toBe(true);
  expect(keepsSetCookie("__Host-app_ok=1; Domain")).toBe(false);
  expect(keepsSetCookie("__Host-app_ok=1; DOMAIN = localhost")).toBe(false);
});

test("a share-link visitor reaches app code as kind, role and can, with no id or label", () => {
  const visitor = forwardHeaders([], {
    artifact: context.artifact,
    viewer: { kind: "anonymous", role: "viewer", actions: ["artifact.read", "data.read"] },
  });
  expect(names(visitor)).toEqual([
    "bricole-artifact-id",
    "bricole-artifact-revision",
    "bricole-artifact-title",
    "bricole-viewer-kind",
    "bricole-viewer-role",
    "bricole-viewer-can",
  ]);
  expect(value(visitor, "bricole-viewer-kind")).toBe("anonymous");
  expect(value(visitor, "bricole-viewer-can")).toBe("artifact.read data.read");
});
