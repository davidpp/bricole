import { expect, test } from "bun:test";
import { defaultLimits } from "./limits";
import {
  exceededLimit,
  limits,
  Manifest,
  manifestIssues,
  type Manifest as ManifestType,
} from "./manifest";

const digest = (n: number) => `sha256:${n.toString(16).padStart(2, "0").repeat(32)}`;
const file = (path: string, n: number, type = "text/html; charset=utf-8") => ({
  path,
  digest: digest(n),
  size: 10,
  type,
});
const parse = (manifest: object): ManifestType => Manifest.parse(manifest);
const issues = (manifest: object, purpose: "create" | "publish" = "publish") =>
  manifestIssues(parse(manifest), purpose).map((issue) => issue.path);

test("paths are relative, without empty, dot or reserved segments", () => {
  for (const path of ["index.html", "assets/app.js", "a b/ç.css"])
    expect(Manifest.safeParse({ files: [file(path, 1)] }).success).toBe(true);
  for (const path of [
    "/index.html",
    "a//b",
    "./a",
    "a/../b",
    "a\\b",
    "__bricole/x",
    "x\u0007",
    "",
    "é".repeat(257),
  ])
    expect(Manifest.safeParse({ files: [file(path, 1)] }).success).toBe(false);
});

test("the manifest names no kind, renderer or template", () => {
  expect(Manifest.safeParse({ files: [], kind: "page" }).success).toBe(false);
  expect(Manifest.safeParse({ files: [], template: "x" }).success).toBe(false);
});

test("the empty bundle is valid only at create", () => {
  expect(issues({ files: [] }, "create")).toEqual([]);
  expect(issues({ files: [] }, "publish")).toEqual(["manifest.entry"]);
});

test("a static revision needs an entry asset and may declare only live", () => {
  expect(
    issues({ files: [file("index.html", 1)], entry: "index.html", bindings: ["live"] }),
  ).toEqual([]);
  expect(issues({ files: [file("index.html", 1)] })).toEqual(["manifest.entry"]);
  expect(issues({ files: [file("index.html", 1)], entry: "missing.html" })).toEqual([
    "manifest.entry",
  ]);
  expect(
    issues({ files: [file("index.html", 1)], entry: "index.html", bindings: ["database"] }),
  ).toEqual(["manifest.bindings"]);
  expect(issues({ files: [file("index.html", 1)], entry: "index.html", mcp: true })).toEqual([
    "manifest.mcp",
  ]);
});

const server = {
  files: [
    file("server/index.js", 2, "text/javascript"),
    file("migrations/0000_init.sql", 3, "application/sql"),
  ],
  server: { main: "server/index.js", compatibilityDate: "2026-11-18" },
  bindings: ["database", "live"],
  migrations: [{ name: "0000_init", path: "migrations/0000_init.sql" }],
  mcp: true,
};

test("a server revision may omit entry, declare any binding, and list migrations with database", () => {
  expect(issues(server)).toEqual([]);
  expect(issues({ ...server, bindings: ["live"] })).toEqual(["manifest.migrations"]);
  expect(issues({ ...server, entry: "server/index.js" })).toEqual(["manifest.entry"]);
  expect(issues({ ...server, server: { ...server.server, main: "server/main.js" } })).toEqual([
    "manifest.server.main",
  ]);
  expect(issues({ ...server, mcp: false, tools: [] })).toEqual(["manifest.tools"]);
});

test("a create provisions nothing: no server, bindings or mcp", () => {
  expect(issues(server, "create")).toEqual([
    "manifest.server",
    "manifest.bindings",
    "manifest.mcp",
    "manifest.entry",
  ]);
  expect(
    issues({ files: [file("index.html", 1)], entry: "index.html", bindings: ["live"] }, "create"),
  ).toEqual(["manifest.bindings"]);
});

test("a path listed twice is refused", () => {
  expect(
    issues({ files: [file("index.html", 1), file("index.html", 2)], entry: "index.html" }),
  ).toEqual(["manifest.files.1.path"]);
});

test("limits answer apart from validity, naming the limit", () => {
  expect(exceededLimit(parse({ files: [file("index.html", 1)] }))).toBeUndefined();
  expect(
    exceededLimit(parse({ files: [{ ...file("big.bin", 1), size: 26 * 1024 * 1024 }] })),
  ).toContain("25 MiB");
  expect(
    exceededLimit(parse({ files: Array.from({ length: 5001 }, (_, i) => file(`f${i}`, 1)) })),
  ).toContain("at most 5,000 files; this one lists 5,001");
  const big = parse({ files: [{ ...file("big.bin", 1), size: 2048 }] });
  const lowered = { ...defaultLimits.publish, fileBytes: 1024 };
  expect(exceededLimit(big, lowered)).toBe("A file is at most 1 KiB; big.bin is 2 KiB.");
  expect(exceededLimit(big, lowered, () => true)).toBeUndefined();
});

const accepts = (path: string) =>
  Manifest.safeParse({ ...server, server: { ...server.server, publicPostPaths: [path] } }).success;

test("public POST routes name exact app paths", () => {
  expect(accepts("/forms/signup")).toBe(true);
  for (const path of [
    "/mcp",
    "/__bricole/context",
    "/forms/*",
    "//other.example",
    "/../secret",
    "/x%2Fy",
    "/x?q=y",
  ])
    expect(accepts(path)).toBe(false);
});

test("a preview names a raster asset of at most 1 MiB", () => {
  const page = file("index.html", 1);
  const withPreview = (preview: object, extra: object = {}) => ({
    files: [page, { ...file("preview", 2), ...preview }],
    entry: "index.html",
    preview: "preview",
    ...extra,
  });
  for (const type of ["image/png", "image/jpeg", "image/webp"])
    for (const purpose of ["create", "publish"] as const)
      expect(issues(withPreview({ type }), purpose)).toEqual([]);
  expect(issues(withPreview({ type: "image/png", size: limits.previewBytes }))).toEqual([]);
  expect(issues(withPreview({ type: "image/svg+xml" }))).toEqual(["manifest.preview"]);
  expect(issues(withPreview({ type: "image/gif" }))).toEqual(["manifest.preview"]);
  for (const type of [
    "image/png; note=🌱",
    "image/png; x=1",
    "image/pngx",
    "image/png;charset=a b",
  ])
    expect(issues(withPreview({ type }))).toEqual(["manifest.preview"]);
  expect(issues(withPreview({ type: "IMAGE/PNG; charset=binary" }))).toEqual([]);
  expect(issues(withPreview({ type: "image/png", size: limits.previewBytes + 1 }))).toEqual([
    "manifest.preview",
  ]);
  expect(issues({ files: [page], entry: "index.html", preview: "missing.png" })).toEqual([
    "manifest.preview",
  ]);
  // Server code is never served, so it cannot be the preview either.
  const code = { server: { main: "preview", compatibilityDate: "2026-11-01" } };
  expect(issues(withPreview({ type: "image/png" }, code))).toEqual(["manifest.preview"]);
});

test("a listing request is property filters only, at most twenty", () => {
  const files: never[] = [];
  expect(Manifest.safeParse({ files, listing: {} }).success).toBe(true);
  expect(
    Manifest.safeParse({ files, listing: { property: ["project=Apollo", "!draft"] } }).success,
  ).toBe(true);
  expect(Manifest.safeParse({ files, listing: { property: ["Project"] } }).success).toBe(false);
  expect(Manifest.safeParse({ files, listing: { property: Array(21).fill("tags") } }).success).toBe(
    false,
  );
  expect(Manifest.safeParse({ files, listing: { scope: [] } }).success).toBe(false);
  // Twenty filters of 100-byte values: over the 2 KiB a form carries back.
  const long = Array.from({ length: 20 }, (_, i) => `k${i}=${"v".repeat(100)}`);
  expect(Manifest.safeParse({ files, listing: { property: long } }).success).toBe(false);
  expect(Manifest.safeParse({ files, listing: { property: long.slice(0, 15) } }).success).toBe(
    true,
  );
});

const base = "art_abcdefghijklmnopqrstuvwxyz";

test("a base is pinned to a revision or follows a release channel, exactly one", () => {
  expect(issues({ files: [], base: { artifact: base, channel: "stable" } })).toEqual([]);
  expect(issues({ files: [], base: { artifact: base, revision: 5 } }, "create")).toEqual([]);
  for (const bad of [
    { artifact: base },
    { artifact: base, revision: 5, channel: "stable" },
    { artifact: base, channel: "website" },
    { artifact: base, channel: "Stable" },
    { artifact: base, channel: "a".repeat(33) },
    { artifact: base, revision: 0 },
    { artifact: "art_short", channel: "stable" },
    { artifact: base, channel: "stable", policy: "follow" },
  ])
    expect(Manifest.safeParse({ files: [], base: bad }).success).toBe(false);
});

test("a based manifest ships its own files, preview and source, and nothing its base supplies", () => {
  const based = {
    files: [file("content/notes.txt", 1, "text/plain"), file("card.png", 2, "image/png")],
    preview: "card.png",
    source: { repo: "fictional" },
    base: { artifact: base, channel: "stable" },
  };
  expect(issues(based)).toEqual([]);
  expect(issues(based, "create")).toEqual([]);
  const code = [file("server.js", 3, "text/javascript"), file("0001.sql", 4, "application/sql")];
  const fromBase = {
    entry: "content/notes.txt",
    fallback: "content/notes.txt",
    server: { main: "server.js", compatibilityDate: "2026-11-01" },
    bindings: ["database"],
    migrations: [{ name: "0001", path: "0001.sql" }],
    mcp: true,
    tools: [],
    listing: {},
    skill: "content/notes.txt",
  };
  for (const [field, value] of Object.entries(fromBase))
    for (const purpose of ["create", "publish"] as const)
      expect(
        issues({ ...based, files: [...based.files, ...code], [field]: value }, purpose),
      ).toEqual([`manifest.${field}`]);
  expect(issues({ ...based, preview: "content/notes.txt" })).toEqual(["manifest.preview"]);
});

test("a skill names an asset", () => {
  const files = [file("index.html", 1), file("SKILL.md", 2, "text/plain"), file("s.js", 3)];
  const code = { main: "s.js", compatibilityDate: "2026-11-01" };
  expect(issues({ files, entry: "index.html", skill: "SKILL.md" })).toEqual([]);
  expect(issues({ files, entry: "index.html", server: code, skill: "s.js" })).toEqual([
    "manifest.skill",
  ]);
  expect(issues({ files, entry: "index.html", skill: "missing.md" })).toEqual(["manifest.skill"]);
});
