import { expect, test } from "bun:test";
import { fontFiles } from "../layout";
import tokens from "./tokens.css" with { type: "text" };

test("tokens.css declares the faces at the paths renderDocument preloads", () => {
  for (const href of Object.values(fontFiles)) expect(tokens).toContain(`url("${href}")`);
});
