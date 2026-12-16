import { expect, test } from "bun:test";
import { namesAppMcp } from "@bricole/protocol";
import { assetPath, decideServe, stampedTiming, type Servable } from "./serve";

const site: Servable = {
  assets: new Set(["index.html", "about/index.html", "assets/app.js", "a b.txt"]),
  entry: "index.html",
  fallback: "index.html",
  server: false,
};
const app: Servable = { assets: new Set(["assets/app.js"]), server: true };

test("/ is the entry, a trailing slash its directory's index, and paths are percent-decoded", () => {
  expect(assetPath("/", "index.html")).toBe("index.html");
  expect(assetPath("/about/", undefined)).toBe("about/index.html");
  expect(assetPath("/a%20b.txt", undefined)).toBe("a b.txt");
  expect(assetPath("/%E0%A4%A", undefined)).toBeUndefined();
});

test("assets come first, for GET and HEAD", () => {
  expect(decideServe(site, "GET", "/")).toEqual({ kind: "asset", path: "index.html" });
  expect(decideServe(site, "HEAD", "/assets/app.js")).toEqual({
    kind: "asset",
    path: "assets/app.js",
  });
  expect(decideServe(app, "GET", "/assets/app.js")).toEqual({
    kind: "asset",
    path: "assets/app.js",
  });
});

test("server code answers what no asset matches, every other method included", () => {
  expect(decideServe(app, "GET", "/")).toEqual({ kind: "server" });
  expect(decideServe(app, "POST", "/assets/app.js")).toEqual({ kind: "server" });
  expect(decideServe(app, "GET", "/api/items")).toEqual({ kind: "server" });
});

test("without server code, a GET that matches nothing gets the fallback, and the rest 404", () => {
  expect(decideServe(site, "GET", "/week/2026-11-23")).toEqual({
    kind: "fallback",
    path: "index.html",
  });
  expect(decideServe(site, "POST", "/")).toEqual({ kind: "not-found" });
  expect(decideServe({ ...site, fallback: undefined }, "GET", "/missing")).toEqual({
    kind: "not-found",
  });
});

test("the host's reserved prefix never reaches an asset or app code", () => {
  expect(
    decideServe({ ...app, assets: new Set(["__bricole/context"]) }, "GET", "/__bricole/context"),
  ).toEqual({
    kind: "not-found",
  });
});

test("server code never answers the app's /mcp, under any spelling an app router might match", () => {
  for (const path of [
    "/mcp",
    "/mcp/",
    "/MCP",
    "/Mcp/",
    "//mcp",
    "/mcp//",
    "/./mcp",
    "/x/../mcp",
    "/mcp/x/..",
    "/%6Dcp",
    "/%256Dcp",
    "/%25256Dcp",
    "/%2Fmcp",
    "/x%2F..%2Fmcp",
    "/%5Cmcp",
    "/mcp%2F",
    "/mcp/x%2F..",
    "/mcp/a%2Fb/%252e%252e",
  ]) {
    for (const method of ["GET", "HEAD", "POST", "DELETE"])
      expect(decideServe(app, method, path)).toEqual({ kind: "not-found" });
    expect(namesAppMcp(path)).toBe(true);
  }
});

test("an asset or the fallback at /mcp still serves, being inert", () => {
  expect(decideServe({ ...app, assets: new Set(["mcp"]) }, "GET", "/mcp")).toEqual({
    kind: "asset",
    path: "mcp",
  });
  expect(decideServe({ ...app, assets: new Set(["mcp"]) }, "POST", "/mcp")).toEqual({
    kind: "not-found",
  });
  expect(decideServe(site, "GET", "/mcp")).toEqual({ kind: "fallback", path: "index.html" });
});

test("a path whose decoding stays ambiguous is refused like /mcp, whatever it names", () => {
  for (const path of ["/%252525256Dcp", "/files/%25252525252541", "/mcp/%E0%A4%A", "/files/%C0"]) {
    expect(namesAppMcp(path)).toBe(true);
    expect(decideServe(app, "POST", path)).toEqual({ kind: "not-found" });
  }
});

test("ordinary app routes, subroutes of /mcp included, stay the app's", () => {
  for (const path of [
    "/",
    "/mcp-help",
    "/mcps",
    "/api/mcp",
    "/tools/mcp/",
    "/mcp.html",
    "/mcp/tools",
    "/mcp/tools/list",
    "/mcp%2Ftools",
    "/MCP/sessions/abc",
    "/%",
    "/discount/100%25",
    "/caf%C3%A9",
    "/files/%252541",
  ]) {
    expect(namesAppMcp(path)).toBe(false);
    expect(decideServe(app, "POST", path)).toEqual({ kind: "server" });
  }
});

test("an app's Server-Timing keeps its own metrics and loses any bricole-revision, which only the host sets", () => {
  expect(stampedTiming(null, 4)).toBe("bricole-revision;desc=4");
  expect(stampedTiming("db;dur=3", 4)).toBe("db;dur=3, bricole-revision;desc=4");
  expect(
    stampedTiming(
      'bricole-revision;desc=99, db;dur=3;desc="a, b; bricole-revision;desc=1", BRICOLE-REVISION ;desc=7,cache;desc=hit',
      4,
    ),
  ).toBe('db;dur=3;desc="a, b; bricole-revision;desc=1", cache;desc=hit, bricole-revision;desc=4');
});

test("an app metric whose quote never closes is dropped, so the host's stamp stays outside it", () => {
  // Appended inside the open quote, the stamp would be part of the app's description, and the
  // browser would list no bricole-revision at all.
  expect(stampedTiming('x;desc="unterminated, bricole-revision;desc=9', 4)).toBe(
    "bricole-revision;desc=4",
  );
  expect(stampedTiming('db;dur=3, x;desc="open', 4)).toBe("db;dur=3, bricole-revision;desc=4");
  expect(stampedTiming('db;dur=3, x;desc="ends in \\', 4)).toBe(
    "db;dur=3, bricole-revision;desc=4",
  );
});
