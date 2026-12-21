import { expect, test } from "bun:test";
import { minute, second } from "@bricole/protocol/constants";
import { remainingGrant } from "./server";

const end = "2026-11-25T12:00:00.000Z";
const deadline = Date.parse(end);

test("each exchange and refresh stays inside the original connection and the configured windows", () => {
  expect(remainingGrant(end, deadline - 30 * minute, 300, 900)).toEqual({
    accessTokenTTL: 300,
    refreshTokenTTL: 900,
    refreshTokenIdleTTL: 900,
  });
  expect(remainingGrant(end, deadline - minute - 1, 300, 900)).toEqual({
    accessTokenTTL: 60,
    refreshTokenTTL: 60,
    refreshTokenIdleTTL: 60,
  });
  expect(remainingGrant(end, deadline - 59 * second, 300, 900)).toBeUndefined();
  expect(remainingGrant(end, deadline, 300, 900)).toBeUndefined();
  expect(remainingGrant("invalid", deadline, 300, 900)).toBeUndefined();
});
