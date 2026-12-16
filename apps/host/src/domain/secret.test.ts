import { expect, test } from "bun:test";
import { formatSecret, secretPattern } from "./secret";

test("32 bytes are the 43 base64url characters btoa writes, unpadded", () => {
  for (let run = 0; run < 50; run++) {
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    const expected = Buffer.from(bytes).toString("base64url");
    expect(formatSecret(bytes)).toBe(expected);
    expect(secretPattern.test(formatSecret(bytes))).toBe(true);
  }
  expect(() => formatSecret(new Uint8Array(31))).toThrow(RangeError);
});
