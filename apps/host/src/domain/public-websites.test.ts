import { expect, test } from "bun:test";
import { publicWebsites } from "./public-websites";

test("an installation without the policy serves websites, and only an exact value decides otherwise", () => {
  expect(publicWebsites(undefined)).toBe(true);
  expect(publicWebsites("true")).toBe(true);
  expect(publicWebsites("false")).toBe(false);
  for (const malformed of ["", "TRUE", "False", " true", "0", "off", null, true, false, 1, {}])
    expect(publicWebsites(malformed)).toBeUndefined();
});
