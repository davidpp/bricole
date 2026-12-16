import { expect, test } from "bun:test";
import { contextOf } from "./context";

// The body GET /__bricole/context answers (protocol's BricoleContext), as the host sends it.
const artifact = { id: `art_${"a".repeat(26)}`, title: "Fictional chores", revision: 3 };
const body = (viewer: Record<string, unknown>) => ({
  artifact,
  viewer,
  shellOrigin: "https://host.example.invalid",
  bindings: ["database", "live"],
});
const member = {
  id: `act_${"b".repeat(26)}`,
  label: "Sam Rivera",
  kind: "person",
  role: "contributor",
  actions: ["artifact.read", "data.read", "data.write"],
};
const visitor = { kind: "anonymous", role: "viewer", actions: ["artifact.read", "data.read"] };

test("reads a member, and the connection an agent acts through", () => {
  expect(contextOf(body(member))?.viewer).toEqual(member as never);
  const via = { id: `con_${"c".repeat(26)}`, label: "Claude Code" };
  expect(contextOf(body({ ...member, kind: "agent", via }))?.viewer).toEqual({
    ...member,
    kind: "agent",
    via,
  } as never);
  expect(contextOf(body({ ...member, via: { id: 7 } }))).toBeUndefined();
});

test("reads a share link's visitor with no id or label", () => {
  const read = contextOf(body(visitor));
  expect(read?.viewer).toEqual(visitor as never);
  expect(read?.bindings).toEqual(["database", "live"]);
});

test("refuses a visitor that names someone or holds more than the viewer role", () => {
  for (const viewer of [
    { ...visitor, id: member.id },
    { ...visitor, label: "Sam Rivera" },
    { ...visitor, role: "contributor" },
    { ...visitor, actions: "artifact.read" },
    { kind: "visitor", role: "viewer", actions: [] },
  ])
    expect(contextOf(body(viewer))).toBeUndefined();
});

test("an instance's context names the base revision it serves; a malformed base is left out", () => {
  const base = { artifact: `art_${"c".repeat(26)}`, revision: 7 };
  expect(contextOf({ ...body(member), base })?.base).toEqual(base);
  expect(contextOf({ ...body(member), base: { artifact: base.artifact } })).not.toHaveProperty(
    "base",
  );
  expect(contextOf(body(member))).not.toHaveProperty("base");
});
