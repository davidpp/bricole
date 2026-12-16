import type { Result } from "@bricole/protocol";

/**
 * A request body read whole, up to `limit` bytes. A declared `Content-Length` over the limit is
 * refused before a byte is read, and reading stops as soon as the stream passes the limit, so
 * nothing larger is ever buffered. Unlike edge/body.ts's uploads, a missing length is allowed:
 * OAuth clients and MCP clients may send a form or a JSON-RPC message chunked.
 */
export async function readBounded(
  request: Request,
  limit: number,
): Promise<Result<Uint8Array, "too-large">> {
  const declared = Number(request.headers.get("Content-Length") ?? "0");
  if (Number.isFinite(declared) && declared > limit) return { ok: false, error: "too-large" };
  if (request.body === null) return { ok: true, value: new Uint8Array() };
  const chunks: Uint8Array[] = [];
  let length = 0;
  const reader = request.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > limit) {
      await reader.cancel();
      return { ok: false, error: "too-large" };
    }
    chunks.push(value);
  }
  const out = new Uint8Array(length);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.byteLength;
  }
  return { ok: true, value: out };
}

/**
 * The same request with its body replaced by bytes already read, for the next reader. Its abort
 * signal is kept, so a reader that watches for the client going away still sees it.
 */
export function withBody(request: Request, body: Uint8Array): Request {
  return new Request(request.url, {
    method: request.method,
    headers: request.headers,
    body,
    signal: request.signal,
  });
}

/**
 * A form body's fields, decoded by the runtime's own `Request.formData()`, as the OAuth library
 * decodes the same bytes, so a wrapper and the library cannot disagree on a field's name; or
 * undefined when the body is not a form.
 */
export async function formFields(
  request: Request,
  body: Uint8Array,
): Promise<FormData | undefined> {
  if (!isFormEncoded(request)) return undefined;
  try {
    return await new Request(request.url, {
      method: "POST",
      headers: { "Content-Type": request.headers.get("Content-Type") ?? "" },
      body,
    }).formData();
  } catch {
    return undefined;
  }
}

/** Whether a request's media type is a form, compared as RFC 9110 says: without case or parameters. */
export function isFormEncoded(request: Request): boolean {
  const type = request.headers.get("Content-Type") ?? "";
  return type.split(";")[0]?.trim().toLowerCase() === "application/x-www-form-urlencoded";
}
