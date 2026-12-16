import { expect, test } from "bun:test";
import { defaultLimits } from "@bricole/protocol/limits";
import {
  afterFailure as afterFailureUnder,
  clientKey,
  throttled as throttledUnder,
  visitExpiry as visitExpiryUnder,
  type PasswordThrottle,
  type ThrottleRow,
} from "./share-link";

const { throttles, lifetimes } = defaultLimits;
const failuresPerHour = throttles.passwordFailuresPerHour;

/** The rules under the default limits, unless a test names others. */
const throttled = (
  client: ThrottleRow | undefined,
  artifact: ThrottleRow | undefined,
  now: number,
  limits: PasswordThrottle = throttles,
) => throttledUnder(client, artifact, now, limits);
const afterFailure = (
  client: ThrottleRow | undefined,
  artifact: ThrottleRow | undefined,
  now: number,
  limits: PasswordThrottle = throttles,
) => afterFailureUnder(client, artifact, now, limits);
const visitExpiry = (now: number, password: boolean, link: number | null, under = lifetimes) =>
  visitExpiryUnder(now, password, link, under);

const minute = 60_000;
const hour = 60 * minute;

/** `n` failures in a row from one client, each at the moment the throttle allows. */
function fail(n: number, start = 0, limits: PasswordThrottle = throttles) {
  let client: ThrottleRow | undefined;
  let artifact: ThrottleRow | undefined;
  let now = start;
  const waits: number[] = [];
  for (let i = 0; i < n; i++) {
    const retryAt = throttled(client, artifact, now, limits);
    if (retryAt !== undefined) now = retryAt;
    ({ client, artifact } = afterFailure(client, artifact, now, limits));
    waits.push(client.retryAt === undefined ? 0 : client.retryAt - now);
  }
  return { client, artifact, now, waits };
}

test("a client's first five failures are free, then each waits twice as long, at most 15 minutes", () => {
  expect(fail(12).waits.map((ms) => ms / 1000)).toEqual([
    0, 0, 0, 0, 0, 30, 60, 120, 240, 480, 900, 900,
  ]);
});

test("an installation's password throttles set the free failures and the waits", () => {
  const strict = {
    ...throttles,
    passwordFreeFailures: 0,
    passwordFirstWaitSeconds: 10,
    passwordLongestWaitSeconds: 40,
  };
  expect(fail(5, 0, strict).waits.map((ms) => ms / 1000)).toEqual([10, 20, 40, 40, 40]);
  let artifact: ThrottleRow | undefined;
  for (let i = 0; i < 3; i++) artifact = afterFailure(undefined, artifact, i * minute).artifact;
  expect(throttled(undefined, artifact, 5 * minute)).toBeUndefined();
  expect(
    throttled(undefined, artifact, 5 * minute, { ...throttles, passwordFailuresPerHour: 3 }),
  ).toBe(hour);
});

test("a client must wait out its own backoff before the next attempt is checked", () => {
  const { client, artifact, now } = fail(6);
  expect(throttled(client, artifact, now)).toBe(now + 30_000);
  expect(throttled(client, artifact, now + 30_000)).toBeUndefined();
});

test("a client's row is forgotten an hour after its last failure", () => {
  const { client, now } = fail(8);
  expect(throttled(client, undefined, now + hour)).toBeUndefined();
  expect(afterFailure(client, undefined, now + hour).client.failures).toBe(1);
});

test("thirty failures an hour across every client hold off every attempt until the hour ends", () => {
  let artifact: ThrottleRow | undefined;
  for (let i = 0; i < failuresPerHour; i++)
    // Each from a fresh client, so only the artifact's ceiling counts.
    artifact = afterFailure(undefined, artifact, i * minute).artifact;
  expect(throttled(undefined, artifact, 40 * minute)).toBe(hour);
  expect(throttled(undefined, artifact, hour)).toBeUndefined();
  expect(afterFailure(undefined, artifact, hour).artifact).toEqual({ failures: 1, lastAt: hour });
});

test("one link holder slows only their own address", () => {
  const holder = fail(9);
  expect(throttled(holder.client, holder.artifact, holder.now)).toBeDefined();
  // Another address, the same artifact, at the same moment.
  expect(throttled(undefined, holder.artifact, holder.now)).toBeUndefined();
});

test("an IPv6 address counts by its /64, an IPv4 address whole, and none as one shared client", () => {
  expect(clientKey("2001:db8:85a3:0:1:2:3:4")).toBe("2001:db8:85a3:0::/64");
  expect(clientKey("2001:DB8:85a3::8a2e:370:7334")).toBe("2001:db8:85a3:0::/64");
  expect(clientKey("2001:db8::1")).toBe("2001:db8:0:0::/64");
  expect(clientKey("::1")).toBe("0:0:0:0::/64");
  expect(clientKey("203.0.113.9")).toBe("203.0.113.9");
  expect(clientKey(undefined)).toBe("-");
  expect(clientKey("")).toBe("-");
});

test("a visit lasts 30 days, a day behind a password, and never outlives the link", () => {
  const day = 24 * hour;
  expect(visitExpiry(0, false, null)).toBe(30 * day);
  expect(visitExpiry(0, true, null)).toBe(day);
  expect(visitExpiry(0, false, 2 * day)).toBe(2 * day);
  expect(visitExpiry(0, true, 2 * day)).toBe(day);
});

test("an installation's visit lifetimes set a new visit's end, still never past the link", () => {
  const day = 24 * hour;
  const under = { ...lifetimes, visitSeconds: 3600, protectedVisitSeconds: 600 };
  expect(visitExpiry(0, false, null, under)).toBe(hour);
  expect(visitExpiry(0, true, null, under)).toBe(10 * minute);
  expect(visitExpiry(0, false, 30 * minute, under)).toBe(30 * minute);
  expect(visitExpiry(0, false, day, { ...lifetimes, visitSeconds: 90 * 86_400 })).toBe(day);
});
