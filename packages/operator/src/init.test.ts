import { expect, test } from "bun:test";
import { signIns } from "./args";
import { parseConfig } from "./config";
import { starter } from "./init";

test("init's file for each sign-in parses as that provider, without a checkout-relative schema", async () => {
  for (const signIn of signIns) {
    const text = await starter(signIn);
    const config = parseConfig(text);
    expect(config.identity.provider).toBe(signIn);
    expect(config.$schema).toBeUndefined();
    expect(text).toContain("@bricole/operator/schema/config-1.json");
  }
});
