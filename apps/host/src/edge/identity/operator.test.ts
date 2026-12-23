import { expect, test } from "bun:test";
import { operatorToken, provisioningToken } from "./operator";

const root = "r".repeat(32);
const scoped = "s".repeat(32);
const tokens = (operator?: string, provisioning?: string) => {
  const env = { OPERATOR_TOKEN: operator, PROVISIONING_TOKEN: provisioning };
  return [operatorToken(env), provisioningToken(env)];
};

test("a provisioning token works only beside a different, usable operator token", () => {
  expect(tokens(root, scoped)).toEqual([root, scoped]);
  expect(tokens(undefined, scoped)).toEqual([undefined, undefined]);
  expect(tokens("short", scoped)).toEqual([undefined, undefined]);
  // One value for both would give the provisioning caller the operator's rights.
  expect(tokens(root, root)).toEqual([undefined, undefined]);
});

test("an absent, empty or short provisioning token leaves the operator token as it was", () => {
  for (const provisioning of [undefined, "", "s".repeat(31), scoped + " "])
    expect(tokens(root, provisioning)).toEqual([root, undefined]);
  expect(tokens()).toEqual([undefined, undefined]);
});
