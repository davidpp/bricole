import { expect, test } from "bun:test";
import { instructions } from "./authoring";

test("the platform server's instructions say where discover lists an artifact's own tools", () => {
  expect(instructions).toContain("after discover lists them under tools.list.");
});
