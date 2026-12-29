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

type Range = { readonly start: number; readonly end: number };

/**
 * The one byte range a request asks for, `end` exclusive; "unsatisfiable" when it starts past the
 * file; undefined to answer the whole file, as for several ranges or an If-Range naming other bytes.
 */
export function rangeOf(
  request: Request,
  size: number,
  etag: string,
): Range | "unsatisfiable" | undefined {
  if (request.method !== "GET") return undefined;
  const match = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get("Range")?.trim() ?? "");
  const [, first = "", last = ""] = match ?? [];
  if (first === "" && last === "") return undefined;
  const condition = request.headers.get("If-Range");
  if (condition !== null && condition !== etag) return undefined;
  if (first === "") {
    const length = Math.min(Number(last), size);
    return length === 0 ? "unsatisfiable" : { start: size - length, end: size };
  }
  const start = Number(first);
  if (last !== "" && Number(last) < start) return undefined;
  if (start >= size) return "unsatisfiable";
  return { start, end: last === "" ? size : Math.min(Number(last) + 1, size) };
}

/**
 * One file's answer: 304 when the client holds it already, its headers alone for HEAD, else its
 * bytes, or the range of them asked for. `extra` adds the pinned view's policy. The bytes are read
 * only when they are sent.
 */
export function fileResponse(
  file: StoredFile,
  request: Request,
  body: (start: number, end: number) => BodyInit,
  extra: Readonly<Record<string, string>> = {},
): Response {
  const etag = `"${file.digest}"`;
  const headers = new Headers({
    ETag: etag,
    "Cache-Control": "private, no-cache",
    "X-Content-Type-Options": "nosniff",
    "Accept-Ranges": "bytes",
    ...extra,
  });
  if (matchesEtag(request.headers.get("If-None-Match"), etag))
    return new Response(null, { status: 304, headers });
  const range = rangeOf(request, file.size, etag);
  if (range === "unsatisfiable") {
    headers.set("Content-Range", `bytes */${file.size}`);
    return new Response(null, { status: 416, headers });
  }
  const { start, end } = range ?? { start: 0, end: file.size };
  headers.set("Content-Type", file.type);
  headers.set("Content-Length", String(end - start));
  if (request.method === "HEAD") return new Response(null, { status: 200, headers });
  if (range !== undefined) headers.set("Content-Range", `bytes ${start}-${end - 1}/${file.size}`);
  return new Response(body(start, end), { status: range === undefined ? 200 : 206, headers });
}
