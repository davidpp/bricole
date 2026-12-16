import { expect, test } from "bun:test";
import { readBytes } from "./body";

// Codex review of 62420e5, finding 6: an upload is read against its Content-Length and the limit.

const put = (body: BodyInit | null, length?: string) => {
  const headers = new Headers();
  if (length !== undefined) headers.set("Content-Length", length);
  return new Request("http://localhost/x", {
    method: "PUT",
    body,
    headers,
    duplex: "half",
  } as RequestInit);
};

const stream = (chunks: readonly Uint8Array[]) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });

test("bytes within the limit and their declared length are read whole", async () => {
  expect(
    await readBytes(put(stream([new Uint8Array([1, 2]), new Uint8Array([3])]), "3"), 10),
  ).toEqual({
    ok: true,
    value: new Uint8Array([1, 2, 3]),
  });
  expect(await readBytes(put(null, "0"), 10)).toEqual({ ok: true, value: new Uint8Array() });
});

test("a declared length over the limit is refused before a byte is read", async () => {
  const request = put(stream([new Uint8Array(11)]), "11");
  expect(await readBytes(request, 10)).toEqual({ ok: false, error: "too-large" });
  expect(request.bodyUsed).toBe(false);
});

test("an upload without Content-Length, or with a malformed one, is refused", async () => {
  const request = new Request("http://localhost/x", { method: "PUT" });
  expect(await readBytes(request, 10)).toEqual({ ok: false, error: "length-required" });
  expect(await readBytes(put(stream([]), "-1"), 10)).toEqual({
    ok: false,
    error: "length-required",
  });
});

test("a body longer or shorter than its declared length is refused, and reading stops at the bound", async () => {
  expect(await readBytes(put(stream([new Uint8Array(4), new Uint8Array(4)]), "5"), 10)).toEqual({
    ok: false,
    error: "length-mismatch",
  });
  expect(await readBytes(put(stream([new Uint8Array(2)]), "5"), 10)).toEqual({
    ok: false,
    error: "length-mismatch",
  });
});
