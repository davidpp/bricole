import { expect, test } from "bun:test";
import { Digest } from "@bricole/protocol";
import { previewHeaders } from "./read-preview";

const digest = Digest.parse(`sha256:${"ab".repeat(32)}`);

test("a preview is kept a year only under its own digest, and never across callers", () => {
  expect(previewHeaders(digest, digest)).toEqual({
    "Cache-Control": "private, max-age=31536000, immutable",
    Vary: "Cookie, Authorization",
  });
  for (const v of [undefined, `sha256:${"cd".repeat(32)}`, "x".repeat(5000)])
    expect(previewHeaders(v, digest)).toEqual({
      "Cache-Control": "private, no-cache",
      Vary: "Cookie, Authorization",
    });
});
