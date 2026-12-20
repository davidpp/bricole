import { expect, test } from "bun:test";
import { join } from "node:path";
import { generatedPassword, localDay, zoneAt } from "./share";

test("a generated password is four groups of four from the unambiguous alphabet", () => {
  const password = generatedPassword();
  expect(password).toMatch(/^[a-km-np-z2-9]{4}(-[a-km-np-z2-9]{4}){3}$/);
  // Every byte maps by its low five bits, so the alphabet's ends are reachable.
  expect(generatedPassword((bytes) => bytes.fill(0))).toBe("aaaa-aaaa-aaaa-aaaa");
  expect(generatedPassword((bytes) => bytes.fill(255))).toBe("9999-9999-9999-9999");
});

test("an expiry reads as the day where the browser is", () => {
  expect(localDay(new Date(2026, 11, 10, 23, 59))).toBe("2026-12-10");
  expect(localDay(new Date(2027, 0, 2))).toBe("2027-01-02");
});

test("a chosen day ends at that day's own offset, across a change of daylight saving", () => {
  // A zone set on a running process does not always reach its dates, so a child starts in it.
  const child = Bun.spawnSync(
    [
      process.execPath,
      "-e",
      `import { zoneAt } from ${JSON.stringify(join(import.meta.dir, "share.ts"))};
console.log(JSON.stringify([zoneAt("2026-12-23"), zoneAt("2027-07-01")]));`,
    ],
    { env: { ...process.env, TZ: "America/Montreal" } },
  );
  expect(child.stderr.toString()).toBe("");
  // December is EST, five hours behind; July is EDT, four.
  expect(JSON.parse(child.stdout.toString())).toEqual([300, 240]);
  expect(zoneAt("2027/07/01")).toBeUndefined();
});
