import { expect, test } from "bun:test";
import { createMemoryHistory } from "@tanstack/react-router";
import { listingRouter } from "./listing-filter";

test("filtering preserves opaque paging cursors and keeps the filter out of the request URL", async () => {
  const history = createMemoryHistory({ initialEntries: ["/?owned=0012&shared=5%2B4#shared"] });
  const router = listingRouter("/");
  router.update({ history, origin: "https://host.example", isServer: false });
  await router.load();
  const filter = "one + two & 25% #42 / été";
  await router.navigate({
    to: "/",
    search: true,
    hash: new URLSearchParams({ filter }).toString(),
    replace: true,
  });
  expect(history.location.search).toBe("?owned=0012&shared=5%2B4");
  expect(new URLSearchParams(history.location.hash.slice(1)).get("filter")).toBe(filter);
  await router.navigate({ to: "/", search: true, hash: "", replace: true });
  expect(history.location.href).toBe("/?owned=0012&shared=5%2B4");
});

test("filtering keeps every repeated property filter beside the cursors", async () => {
  const start =
    "/?owned=0012&view=list&property=status%3Ddraft&property=%21team&property=tags%3Da%3Db";
  const history = createMemoryHistory({ initialEntries: [start] });
  const router = listingRouter("/");
  router.update({ history, origin: "https://host.example", isServer: false });
  await router.load();
  await router.navigate({
    to: "/",
    search: true,
    hash: new URLSearchParams({ filter: "notes" }).toString(),
    replace: true,
  });
  const params = new URLSearchParams(history.location.search);
  expect(params.getAll("property")).toEqual(["status=draft", "!team", "tags=a=b"]);
  expect(params.get("owned")).toBe("0012");
  expect(params.get("view")).toBe("list");
});
