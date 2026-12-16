import { expect, test } from "bun:test";
import { listingPath } from "./api";

// The relay's listing read: the page's filters ride as repeated property= parameters, as the
// library's own filter sends them, so the host narrows within what the viewer allowed.

test("each filter is its own property parameter, encoded, before the cursor", () => {
  expect(listingPath("owned", [], null)).toBe("/api/artifacts?relation=owned&limit=100");
  const path = listingPath("shared", ["team=Design & Ops", "!archived"], "c1");
  expect(path).toBe(
    "/api/artifacts?relation=shared&limit=100&property=team%3DDesign+%26+Ops&property=%21archived&cursor=c1",
  );
  expect(new URL(path, "https://host.example").searchParams.getAll("property")).toEqual([
    "team=Design & Ops",
    "!archived",
  ]);
});
