import { expect, test } from "bun:test";
import { startupAlarm } from "./wake";

const now = Date.parse("2026-11-30T19:31:00Z");

test("pending work pulls an alarm left for later forward to now", () => {
  // The hour close an object set when it still metered usage, and one far in the future.
  expect(startupAlarm(Date.parse("2026-11-30T20:00:00Z"), now)).toBe(now);
  expect(startupAlarm(Date.parse("2027-06-01T00:00:00Z"), now)).toBe(now);
});

test("with no alarm the work runs now; an alarm already due is left alone", () => {
  expect(startupAlarm(null, now)).toBe(now);
  expect(startupAlarm(now, now)).toBeUndefined();
  expect(startupAlarm(now - 1, now)).toBeUndefined();
});
