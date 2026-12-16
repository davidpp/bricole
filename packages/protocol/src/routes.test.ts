import { expect, test } from "bun:test";
import { shareablePath, withViewPath } from "./routes";

test("a shell link carries one app route, including its nested query", () => {
  const path = "/?review=offline-queue&revision=2";
  expect(shareablePath(path)).toBe(true);
  const link = new URL(withViewPath("/a/example", path), "https://host.example");
  expect(link.pathname).toBe("/a/example");
  expect(link.searchParams.getAll("path")).toEqual([path]);
  expect(withViewPath(link.pathname, "/")).toBe("/a/example");
});

test("public view paths exclude ambiguous redirects, fragments and reserved routes", () => {
  for (const path of [
    "//elsewhere.example",
    "/.//other",
    "/x/%2e%2e//other",
    "/x#anchor",
    "/__bricole/context",
    "/%255f%255fbricole%2fcontext",
    "/__bricole/revisions/1/%2e%2e%2f%2e%2e%2f%2e%2e%2fview",
    "/%6dcp",
    "/mcp ",
    "/mcp/a%2Fb/%252e%252e",
    "/" + "a".repeat(1024),
  ])
    expect(shareablePath(path)).toBe(false);
  for (const path of ["/", "/projects/2", "/mcp-help", "/files/caf%C3%A9", "/?filter=%23ready"])
    expect(shareablePath(path)).toBe(true);
});
