import type { Result } from "@bricole/protocol";

/** Why a raw body was not read. */
export type BodyRefusal = "length-required" | "too-large" | "length-mismatch";

/**
 * A raw upload, read against its declared `Content-Length` and `limit`. A length
 * over the limit is refused before a byte is read, and reading stops as soon as the body runs past
 * what it declared, so no upload is buffered beyond the limit.
 */
export async function readBytes(
  request: Request,
  limit: number,
): Promise<Result<Uint8Array, BodyRefusal>> {
  const header = request.headers.get("Content-Length");
  if (header === null || !/^[0-9]+$/.test(header)) return { ok: false, error: "length-required" };
  const declared = Number(header);
  if (declared > limit) return { ok: false, error: "too-large" };
  const out = new Uint8Array(declared);
  let at = 0;
  if (request.body !== null) {
    const reader = request.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (at + value.byteLength > declared) {
        await reader.cancel();
        return { ok: false, error: "length-mismatch" };
      }
      out.set(value, at);
      at += value.byteLength;
    }
  }
  return at === declared ? { ok: true, value: out } : { ok: false, error: "length-mismatch" };
}
