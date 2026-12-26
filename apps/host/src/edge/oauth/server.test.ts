import { expect, test } from "bun:test";
import { minute, second } from "@bricole/protocol/constants";
import { accessLifetime } from "./server";

const end = "2026-11-25T12:00:00.000Z";
const deadline = Date.parse(end);

test("an access token never outlives its connection, and none is issued in the last minute", () => {
  expect(accessLifetime(end, deadline - 30 * minute, 300)).toBe(300);
  expect(accessLifetime(end, deadline - minute - 1, 300)).toBe(60);
  expect(accessLifetime(end, deadline - 59 * second, 300)).toBeUndefined();
  expect(accessLifetime(end, deadline, 300)).toBeUndefined();
  expect(accessLifetime("invalid", deadline, 300)).toBeUndefined();
});
