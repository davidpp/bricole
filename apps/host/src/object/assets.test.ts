import { expect, test } from "bun:test";
import { Digest, Revision } from "@bricole/protocol";
import { fileResponse, matchesEtag } from "./operations/stored-file";
import { notInRevision, pinnedPolicy } from "./operations/assets";
import { noGrant } from "./operations/stored-origin";
import { revisionTiming } from "../domain/serve";

// How a file answers once the supervisor has checked the grant and found it: the revalidation the
// browser does on every request, and the inert policy of a pinned revision.

const file = { digest: Digest.parse(`sha256:${"0a".repeat(32)}`), size: 5, type: "text/html" };
const etag = `"${file.digest}"`;
const bytes = () => new TextEncoder().encode("hello");
const slice = (start: number, end: number) => bytes().slice(start, end);
const ask = (headers: Record<string, string>, method = "GET") =>
  fileResponse(file, new Request("http://art.localhost/", { method, headers }), slice);
const unread = () => {
  throw new Error("read the bytes");
};

test("If-None-Match matches the digest, weakly, in a list, or as *", () => {
  expect(matchesEtag(null, etag)).toBe(false);
  expect(matchesEtag(etag, etag)).toBe(true);
  expect(matchesEtag(`"other", W/${etag}`, etag)).toBe(true);
  expect(matchesEtag("*", etag)).toBe(true);
  expect(matchesEtag(`"sha256:${"0b".repeat(32)}"`, etag)).toBe(false);
});

test("a file answers its bytes with its digest as ETag and private, no-cache", async () => {
  const answer = fileResponse(file, new Request("http://art.localhost/"), bytes);
  expect(answer.status).toBe(200);
  expect(answer.headers.get("ETag")).toBe(etag);
  expect(answer.headers.get("Cache-Control")).toBe("private, no-cache");
  expect(answer.headers.get("Content-Type")).toBe("text/html");
  expect(await answer.text()).toBe("hello");
});

test("a revalidation answers 304 without reading the bytes, and HEAD answers headers alone", async () => {
  const again = new Request("http://art.localhost/", { headers: { "If-None-Match": etag } });
  const revalidated = fileResponse(file, again, unread);
  expect(revalidated.status).toBe(304);
  expect(revalidated.headers.get("ETag")).toBe(etag);
  const head = fileResponse(file, new Request("http://art.localhost/", { method: "HEAD" }), unread);
  expect(head.status).toBe(200);
  expect(head.headers.get("Content-Length")).toBe("5");
  expect(await head.text()).toBe("");
});

test("a byte range answers 206 with only those bytes, and one past the end answers 416", async () => {
  for (const [range, content, text] of [
    ["bytes=0-1", "bytes 0-1/5", "he"],
    ["bytes=1-", "bytes 1-4/5", "ello"],
    ["bytes=-2", "bytes 3-4/5", "lo"],
    ["bytes=3-99", "bytes 3-4/5", "lo"],
    ["bytes=-99", "bytes 0-4/5", "hello"],
  ] as const) {
    const answer = ask({ Range: range });
    expect(answer.status).toBe(206);
    expect(answer.headers.get("Content-Range")).toBe(content);
    expect(answer.headers.get("Content-Length")).toBe(String(text.length));
    expect(await answer.text()).toBe(text);
  }
  for (const range of ["bytes=5-", "bytes=-0"]) {
    const refused = ask({ Range: range });
    expect(refused.status).toBe(416);
    expect(refused.headers.get("Content-Range")).toBe("bytes */5");
  }
  // Several ranges, a malformed one, HEAD, and an If-Range naming other bytes answer the whole file.
  for (const answer of [
    ask({ Range: "bytes=0-1,3-4" }),
    ask({ Range: "bytes=3-1" }),
    ask({ Range: "bytes=0-1" }, "HEAD"),
    ask({ Range: "bytes=0-1", "If-Range": '"other"' }),
  ]) {
    expect(answer.status).toBe(200);
    expect(answer.headers.get("Content-Length")).toBe("5");
  }
  expect(ask({ Range: "bytes=0-1", "If-Range": etag }).status).toBe(206);
});

test("a pinned revision runs no script, submits nothing, and fetches only its own files", () => {
  const policy = pinnedPolicy(
    "http://art-x.localhost:8794",
    "http://localhost:8794",
    Revision.parse(3),
  );
  const own = "http://art-x.localhost:8794/__bricole/revisions/3/";
  expect(policy.split("; ")).toEqual([
    "sandbox allow-same-origin",
    `default-src ${own}`,
    "script-src 'none'",
    "connect-src 'none'",
    `style-src ${own} 'unsafe-inline'`,
    `img-src ${own} data:`,
    "frame-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
    "frame-ancestors http://localhost:8794",
  ]);
});

test("a caller without a grant gets not-found that clears the origin and is never stored", async () => {
  const answer = noGrant();
  expect(answer.status).toBe(404);
  expect(answer.headers.get("Clear-Site-Data")).toBe('"cache", "storage"');
  expect(answer.headers.get("Cache-Control")).toBe("private, no-store");
  expect(await answer.json()).toMatchObject({ error: "not-found" });
});

test("a head file names the revision it came from, on its 304 as well, for the page to read", () => {
  expect(revisionTiming(Revision.parse(7))).toBe("bricole-revision;desc=7");
  const stamp = { "Server-Timing": revisionTiming(Revision.parse(7)) };
  const fresh = fileResponse(file, new Request("http://art.localhost/"), bytes, stamp);
  expect(fresh.headers.get("Server-Timing")).toBe("bricole-revision;desc=7");
  const again = new Request("http://art.localhost/", { headers: { "If-None-Match": etag } });
  expect(fileResponse(file, again, unread, stamp).headers.get("Server-Timing")).toBe(
    "bricole-revision;desc=7",
  );
});

test("a page revision n has no file for says so in the frame, inert: no script, no form", () => {
  const page = notInRevision(Revision.parse(3));
  expect(page).toContain("<h1>This page isn’t in revision 3</h1>");
  expect(page).toContain("Open the live artifact");
  expect(page).not.toMatch(/<script|<form|<iframe|https?:/);
});
