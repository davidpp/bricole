import { expect, test } from "bun:test";
import { PropertyDefinition } from "@bricole/protocol";
import { changeValues, definitionConflict } from "./properties";
import { decideArtifact } from "./gate";
const tags = PropertyDefinition.parse({ key: "tags", name: "Tags", cardinality: "many" });
const status = PropertyDefinition.parse({
  key: "status",
  name: "Status",
  cardinality: "one",
  options: [
    { id: "draft", name: "Draft" },
    { id: "done", name: "Done" },
    { id: "old", name: "Old", disabled: true },
  ],
  setBy: "grants.manage",
});
test("definitions only widen and retain options; enabled keys are capped", () => {
  expect(definitionConflict(tags, { ...tags, cardinality: "one" }, 0)).toBeDefined();
  expect(definitionConflict(tags, { ...tags, options: [] }, 0)).toBeDefined();
  expect(definitionConflict(status, { ...status, options: [] }, 0)).toBeDefined();
  expect(definitionConflict(undefined, tags, 50)).toBeDefined();
  expect(definitionConflict(undefined, { ...tags, disabled: true }, 50)).toBeUndefined();
  expect(definitionConflict(status, { ...status, cardinality: "many" }, 0)).toBeUndefined();
});
test("add/remove normalizes open values and retains spelling", () => {
  expect(changeValues(tags, ["Café"], { add: [" CAFE\u0301 ", "  New   tag  "] })).toEqual([
    "Café",
    "New tag",
  ]);
  expect(changeValues(tags, ["Café"], { remove: ["CAFE\u0301"] })).toEqual([]);
  expect(changeValues(tags, [], { add: [" "] })).toBeString();
  expect(
    changeValues(
      tags,
      Array.from({ length: 20 }, (_, i) => String(i)),
      { add: ["extra"] },
    ),
  ).toBeString();
});
test("one replaces; disabled values remain removable; owner-only gate refuses editors", () => {
  expect(changeValues(status, ["draft"], { add: ["done"] })).toEqual(["done"]);
  expect(changeValues(status, [], { add: ["draft", "done"] })).toBeString();
  expect(changeValues(status, [], { add: ["old"] })).toBeString();
  expect(changeValues(status, [], { add: ["unlisted"] })).toBeString();
  expect(changeValues({ ...status, disabled: true }, ["old"], { remove: ["old"] })).toEqual([]);
  expect(changeValues({ ...status, disabled: true }, [], { add: ["done"] })).toBeString();
  expect(decideArtifact(status.setBy, "editor", { kind: "service-token" }, []).ok).toBe(false);
});

test("repeating held values does not require an enabled key or option", () => {
  expect(changeValues(status, ["old"], { add: ["old"] })).toEqual(["old"]);
  expect(changeValues({ ...tags, disabled: true }, ["Café"], { add: ["CAFÉ"] })).toEqual(["Café"]);
  expect(changeValues({ ...tags, disabled: true }, ["Café"], { add: ["new"] })).toBeString();
});

test("open values count Unicode code points rather than UTF-16 units", () => {
  expect(changeValues(tags, [], { add: ["😀".repeat(100)] })).toEqual(["😀".repeat(100)]);
  expect(changeValues(tags, [], { add: ["😀".repeat(101)] })).toBeString();
});
