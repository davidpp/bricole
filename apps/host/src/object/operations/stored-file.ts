import type { Digest } from "@bricole/protocol";

/** A stored file as serving needs it. */
type StoredFile = { readonly digest: Digest; readonly size: number; readonly type: string };

/** Whether If-None-Match names this ETag, weakly compared as RFC 9110 has it, or is `*`. */
export function matchesEtag(ifNoneMatch: string | null, etag: string): boolean {
  if (ifNoneMatch === null) return false;
  return ifNoneMatch
    .split(",")
    .map((tag) => tag.trim().replace(/^W\//, ""))
    .some((tag) => tag === "*" || tag === etag);
}

/**
 * One file's answer: 304 when the client holds it already, its headers alone for HEAD, else its
 * bytes. `extra` adds the pinned view's policy. The bytes are read only when they are sent.
 */
export function fileResponse(
  file: StoredFile,
  request: Request,
  bytes: () => Uint8Array | undefined,
  extra: Readonly<Record<string, string>> = {},
): Response {
  const etag = `"${file.digest}"`;
  const headers = new Headers({
    ETag: etag,
    "Cache-Control": "private, no-cache",
    "X-Content-Type-Options": "nosniff",
    ...extra,
  });
  if (matchesEtag(request.headers.get("If-None-Match"), etag))
    return new Response(null, { status: 304, headers });
  headers.set("Content-Type", file.type);
  headers.set("Content-Length", String(file.size));
  if (request.method === "HEAD") return new Response(null, { status: 200, headers });
  const body = bytes();
  if (body === undefined) throw new Error(`a listed file's blob ${file.digest} is missing`);
  return new Response(body, { status: 200, headers });
}
