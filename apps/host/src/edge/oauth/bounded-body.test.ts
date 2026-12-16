import { expect, test } from "bun:test";
import { formFields, isFormEncoded, readBounded, withBody } from "./bounded-body";

// Every public POST the OAuth and MCP routes read themselves is bounded before it is parsed.

const stream = (chunks: number[]) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      for (const size of chunks) controller.enqueue(new Uint8Array(size));
      controller.close();
    },
  });

test("a body within the limit is read whole, with or without a declared length", async () => {
  const declared = new Request("https://h/x", { method: "POST", body: "a=1" });
  expect(await readBounded(declared, 16)).toEqual({
    ok: true,
    value: new TextEncoder().encode("a=1"),
  });
  const chunked = new Request("https://h/x", {
    method: "POST",
    body: stream([4, 4]),
    duplex: "half",
  } as RequestInit);
  const read = await readBounded(chunked, 16);
  expect(read.ok && read.value.byteLength).toBe(8);
});

test("a declared length over the limit is refused before reading; a stream that runs past it stops", async () => {
  const declared = new Request("https://h/x", {
    method: "POST",
    headers: { "Content-Length": "17" },
    body: "x".repeat(17),
  });
  expect(await readBounded(declared, 16)).toEqual({ ok: false, error: "too-large" });
  const chunked = new Request("https://h/x", {
    method: "POST",
    body: stream([10, 10]),
    duplex: "half",
  } as RequestInit);
  expect(await readBounded(chunked, 16)).toEqual({ ok: false, error: "too-large" });
});

const form = (type: string) =>
  new Request("https://h/x", { method: "POST", headers: { "Content-Type": type } });

test("a form's media type is matched without case or parameters", () => {
  expect(isFormEncoded(form("application/x-www-form-urlencoded"))).toBe(true);
  expect(isFormEncoded(form("Application/X-WWW-Form-URLEncoded; charset=UTF-8"))).toBe(true);
  expect(isFormEncoded(form("application/json"))).toBe(false);
  expect(isFormEncoded(new Request("https://h/x", { method: "POST" }))).toBe(false);
});

test("a form is decoded as the runtime decodes it: a leading ? stays part of the first name", async () => {
  const body = new TextEncoder().encode("?grant_type=refresh_token&refresh_token=r");
  const request = new Request("https://h/oauth/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
  });
  const fields = await formFields(request, body);
  // The library reads these bytes with Request.formData() and sees no grant_type, so the wrapper
  // must not see one either; URLSearchParams would strip the ? and read a refresh.
  expect(fields?.get("grant_type")).toBeNull();
  expect(fields?.get("?grant_type")).toBe("refresh_token");
  expect(new URLSearchParams(new TextDecoder().decode(body)).get("grant_type")).toBe(
    "refresh_token",
  );
  expect(await formFields(new Request("https://h/x", { method: "POST" }), body)).toBeUndefined();
});

test("a request rebuilt with its bounded body keeps the client's abort signal", () => {
  const controller = new AbortController();
  const original = new Request("https://h/mcp", {
    method: "POST",
    body: "{}",
    signal: controller.signal,
  });
  const rebuilt = withBody(original, new TextEncoder().encode("{}"));
  expect(rebuilt.signal.aborted).toBe(false);
  controller.abort();
  expect(rebuilt.signal.aborted).toBe(true);
});
