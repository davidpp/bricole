import { ArtifactId, Digest, Manifest, Revision } from "@bricole/protocol";
import { expect, test } from "bun:test";
import { baseCollisions, channelStale, effectiveManifest, isReleasable } from "./base";
import { compareHistory } from "./history";

// The base rules over manifests alone: what may be a base, what an instance serves, and when a
// follower asks its base again. The serving and moves themselves are checked on the local Worker.

const file = (path: string, n: number, type = "text/html") => ({
  path,
  digest: Digest.parse(`sha256:${n.toString(16).padStart(2, "0").repeat(32)}`),
  size: 10,
  type,
});
const baseArtifact = ArtifactId.parse(`art_${"b".repeat(26)}`);
const app = Manifest.parse({
  files: [
    file("index.html", 1),
    file("server.js", 2, "text/javascript"),
    file("cover.png", 3, "image/png"),
  ],
  entry: "index.html",
  server: { main: "server.js", compatibilityDate: "2026-11-18" },
  bindings: ["database"],
  preview: "cover.png",
  source: { repo: "base" },
});

test("only a stored, non-empty revision with no base of its own can be released", () => {
  expect(isReleasable(app)).toBe(true);
  expect(isReleasable({ files: [] })).toBe(false);
  expect(
    isReleasable({
      files: [file("notes.txt", 4)],
      base: { artifact: baseArtifact, revision: Revision.parse(1) },
    }),
  ).toBe(false);
});

test("an instance serves the base's app with its own files added, and the base wins a shared path", () => {
  const own = Manifest.parse({
    files: [file("notes.txt", 4, "text/plain"), file("index.html", 5)],
    base: { artifact: baseArtifact, channel: "stable" },
    source: { repo: "mine" },
  });
  const { manifest, shadowed } = effectiveManifest(own, app);
  expect(manifest.entry).toBe("index.html");
  expect(manifest.server?.main).toBe("server.js");
  expect(manifest.bindings).toEqual(["database"]);
  expect(manifest.files.map((f) => [f.path, f.digest])).toEqual([
    ["index.html", file("index.html", 1).digest],
    ["server.js", file("server.js", 2).digest],
    ["cover.png", file("cover.png", 3).digest],
    ["notes.txt", file("notes.txt", 4).digest],
  ]);
  expect(shadowed).toEqual(["index.html"]);
  expect(manifest.preview).toBe("cover.png");
  expect(manifest.source).toEqual({ repo: "mine" });
  expect(manifest.base).toEqual({ artifact: baseArtifact, channel: "stable" });
});

test("an instance's own preview wins over the base's", () => {
  const own = Manifest.parse({
    files: [file("mine.png", 6, "image/png")],
    preview: "mine.png",
    base: { artifact: baseArtifact, revision: 2 },
  });
  expect(effectiveManifest(own, app).manifest.preview).toBe("mine.png");
});

test("a publish naming a path the base defines hears it at that file", () => {
  const own = Manifest.parse({
    files: [file("notes.txt", 4), file("server.js", 7)],
    base: { artifact: baseArtifact, revision: 2 },
  });
  expect(baseCollisions(own, app)).toEqual([
    { path: "manifest.files.1.path", message: expect.stringContaining("server.js") },
  ]);
});

test("a follower asks its base again once a minute, and at once when it never has", () => {
  expect(channelStale(undefined, 0)).toBe(true);
  expect(channelStale(1_000, 60_999)).toBe(false);
  expect(channelStale(1_000, 61_000)).toBe(true);
});

test("a based move allows either list to be a prefix, never another lineage", () => {
  const a = { name: "0001", digest: file("", 8).digest };
  const b = { name: "0002", digest: file("", 9).digest };
  const c = { name: "0002", digest: file("", 10).digest };
  expect(compareHistory("based", [a, b], [a])).toEqual({ kind: "ahead", ahead: [b] });
  expect(compareHistory("based", [a], [a, b])).toEqual({ kind: "apply", from: 1, pending: [b] });
  expect(compareHistory("based", [a, b], [a, c])).toMatchObject({
    kind: "conflict",
    reason: "differs",
  });
  expect(compareHistory("forward", [a, b], [a])).toMatchObject({
    kind: "conflict",
    reason: "behind",
  });
});
