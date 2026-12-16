import { expect, test } from "bun:test";
import { defaultLimits } from "@bricole/protocol/limits";
import { hostLimits, limitsOf } from "./limits";

test("no LIMITS is the defaults; an override changes only its key", () => {
  expect(hostLimits(undefined)).toEqual({ ok: true, limits: defaultLimits });
  const lowered = limitsOf({ LIMITS: '{"publish":{"fileBytes":1048576}}' });
  expect(lowered.publish).toEqual({ ...defaultLimits.publish, fileBytes: 1048576 });
  expect(lowered.retention).toEqual(defaultLimits.retention);
  // Wrangler hands a JSON var over parsed.
  expect(hostLimits({ publish: { inlineBytes: 1024 } })).toMatchObject({
    ok: true,
    limits: { publish: { inlineBytes: 1024 } },
  });
});

test("an invalid LIMITS names every key it gets wrong and never falls back to the defaults", () => {
  const answer = hostLimits('{"publish":{"fileBytes":-1,"chunkBytes":4},"spam":{}}');
  expect(answer.ok).toBe(false);
  if (answer.ok) return;
  expect(answer.message).toContain("LIMITS.publish.fileBytes must be a whole number of bytes");
  expect(answer.message).toContain("LIMITS.publish.chunkBytes is not a publish limit");
  expect(answer.message).toContain("LIMITS.spam is not a limit group");
  expect(hostLimits("[1]")).toMatchObject({ ok: false });
  // Only an absent binding means the defaults; one set empty is a mistake to name.
  expect(hostLimits("")).toMatchObject({ ok: false, message: expect.stringContaining("not JSON") });
  expect(hostLimits("{")).toMatchObject({
    ok: false,
    message: expect.stringContaining("not JSON"),
  });
  // Past its bound is refused, not clamped.
  expect(hostLimits('{"publish":{"fileBytes":40000000}}')).toMatchObject({ ok: false });
  expect(() => limitsOf({ LIMITS: "{" })).toThrow("not JSON");
});
