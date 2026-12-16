import { expect, test } from "bun:test";
import { withViewPath } from "@bricole/protocol";
import { createMemoryHistory } from "@tanstack/react-router";
import { artifactRouter, visitAddress } from "./artifact-router";

test("card history preserves the Worker’s app-view URL across frame updates and traversal", async () => {
  const artifact = "art_abcdefghijklmnopqrstuvwxyz";
  const base = "/a/" + artifact;
  const path = "/rooms/1?name=one%20two&tab=notes";
  const history = createMemoryHistory({ initialEntries: [withViewPath(base, path)] });
  const router = artifactRouter(history);
  router.update({ isServer: false, origin: "https://host.example" });
  await router.load();
  const destination = { to: "/a/$artifact" as const, params: { artifact } };
  await router.navigate({ ...destination, search: true, hash: "access" });
  expect(history.location.href).toBe(withViewPath(base, path) + "#access");
  const nextView = "/rooms/3?tab=notes";
  await router.navigate({ ...destination, search: { path: nextView }, hash: true, replace: true });
  expect(history.location.href).toBe(withViewPath(base, nextView) + "#access");
  history.back();
  expect(history.location.href).toBe(withViewPath(base, path));
  history.forward();
  expect(history.location.href).toBe(withViewPath(base, nextView) + "#access");
});

test("a visitor's address keeps the link's fragment as the view moves", () => {
  const base = "/s/art_abcdefghijklmnopqrstuvwxyz";
  const secret = "#" + "k".repeat(43);
  expect(visitAddress(base, "/", secret)).toBe(base + secret);
  expect(visitAddress(base, "/rooms/3?tab=notes", secret)).toBe(
    withViewPath(base, "/rooms/3?tab=notes") + secret,
  );
});
