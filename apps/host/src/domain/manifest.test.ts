import { Digest, limits, Manifest, utf8Length } from "@bricole/protocol";
import { defaultLimits } from "@bricole/protocol/limits";
import { expect, test } from "bun:test";
import {
  removedActions,
  jsonIssues,
  longestStatement,
  statementLimitExceeded,
  listIssues,
  sizeIssues,
  artifactLimitExceeded,
  canonicalJson,
  filesRefusal,
  fileLimitExceeded,
  inlineLimitExceeded,
  judgeManifest,
  missingDigests,
} from "./manifest";

const publish = defaultLimits.publish;
const forward = { publish, rollback: false, held: () => false };

const digest = (n: number) => Digest.parse(`sha256:${n.toString(16).padStart(2, "0").repeat(32)}`);
const page = (path: string, n: number, size = 10) => ({
  path,
  digest: digest(n),
  size,
  type: "text/html; charset=utf-8",
});

test("canonical JSON sorts keys by code unit, drops absent members and keeps array order", () => {
  expect(canonicalJson({ b: 1, a: [3, 1, { d: null, c: "x" }], e: undefined })).toBe(
    '{"a":[3,1,{"c":"x","d":null}],"b":1}',
  );
  // RFC 8785 orders by UTF-16 code units: "é" (U+00E9) after "z", "😀" (a surrogate pair) after
  // U+FFFD's neighbour "￯", which localeCompare would order otherwise.
  expect(canonicalJson({ z: 1, é: 2, "￯": 3, "😀": 4, A: 5 })).toBe(
    '{"A":5,"z":1,"é":2,"😀":4,"￯":3}',
  );
  expect(canonicalJson({ n: 1e21, m: 0.1, s: "line\nbreak" })).toBe(
    '{"m":0.1,"n":1e+21,"s":"line\\nbreak"}',
  );
});

test("the same manifest written in another key order has the same canonical form", () => {
  const a = Manifest.parse({ entry: "index.html", files: [page("index.html", 1)] });
  const b = Manifest.parse({ files: [{ ...page("index.html", 1) }], entry: "index.html" });
  expect(canonicalJson(a)).toBe(canonicalJson(b));
});

test("files is refused alone, before the validity table, while this host does not offer it", () => {
  const manifest = Manifest.parse({
    files: [page("index.html", 1)],
    bindings: ["files", "database"],
  });
  expect(judgeManifest(manifest, "publish", forward)).toEqual({
    ok: false,
    error: "invalid-request",
    issues: [filesRefusal],
  });
  expect(judgeManifest(manifest, "create", forward)).toMatchObject({ issues: [filesRefusal] });
});

test("a valid based manifest passes step 3 at create and publish; an invalid one hears why", () => {
  const base = { artifact: `art_${"b".repeat(26)}`, channel: "stable" };
  const valid = Manifest.parse({ files: [page("notes.txt", 1)], base });
  expect(judgeManifest(valid, "create", forward)).toEqual({ ok: true });
  expect(judgeManifest(valid, "publish", forward)).toEqual({ ok: true });
  const shipsEntry = Manifest.parse({ files: [page("index.html", 1)], entry: "index.html", base });
  expect(judgeManifest(shipsEntry, "publish", forward)).toMatchObject({
    issues: [{ path: "manifest.entry" }],
  });
});

test("a based manifest hears an issue at each field it may not declare, not the files refusal", () => {
  const manifest = Manifest.parse({
    files: [page("worker.js", 1)],
    base: { artifact: `art_${"b".repeat(26)}`, revision: 3 },
    bindings: ["files"],
    server: { main: "worker.js", compatibilityDate: "2026-11-01" },
  });
  for (const purpose of ["create", "publish"] as const)
    expect(judgeManifest(manifest, purpose, forward)).toEqual({
      ok: false,
      error: "invalid-request",
      issues: [
        expect.objectContaining({ path: "manifest.server" }),
        expect.objectContaining({ path: "manifest.bindings" }),
      ],
    });
});

test("the validity table answers 400 before the limits answer 413", () => {
  const huge = page("index.html", 1, limits.fileBytes + 1);
  expect(judgeManifest(Manifest.parse({ files: [huge] }), "publish", forward)).toMatchObject({
    error: "invalid-request",
  });
  expect(
    judgeManifest(Manifest.parse({ files: [huge], entry: "index.html" }), "publish", forward),
  ).toMatchObject({ error: "too-large" });
  expect(
    judgeManifest(
      Manifest.parse({ files: [page("index.html", 1)], entry: "index.html" }),
      "create",
      forward,
    ),
  ).toEqual({ ok: true });
});

test("missing digests are listed once each, in manifest order", () => {
  const manifest = Manifest.parse({
    files: [page("a.html", 3), page("b.html", 1), page("c.html", 3), page("d.html", 2)],
    entry: "a.html",
  });
  expect(missingDigests(manifest, (d) => d === digest(1))).toEqual([digest(3), digest(2)]);
  expect(missingDigests(manifest, () => true)).toEqual([]);
});

test("the artifact and inline limits name what they hold", () => {
  expect(artifactLimitExceeded(publish, limits.artifactBytes - 10, 10)).toBeUndefined();
  expect(artifactLimitExceeded(publish, limits.artifactBytes - 10, 11)).toContain("1 GiB");
  expect(inlineLimitExceeded(publish, limits.inlineBytes)).toBeUndefined();
  expect(inlineLimitExceeded(publish, limits.inlineBytes + 1)).toContain("4 MiB");
  expect(fileLimitExceeded(publish, limits.fileBytes)).toBeUndefined();
  expect(fileLimitExceeded(publish, limits.fileBytes + 1)).toContain("25 MiB");
});

const held = (d: Digest) => d === digest(1);

test("a lowered limit refuses only what is new: a rollback and bytes already held pass", () => {
  const lowered = { ...publish, fileBytes: 1000, revisionBytes: 4000, artifactBytes: 5000 };
  const manifest = Manifest.parse({
    files: [page("index.html", 1, 3000), page("b.html", 2, 500)],
    entry: "index.html",
  });
  expect(judgeManifest(manifest, "publish", { ...forward, publish: lowered })).toEqual({
    ok: false,
    error: "too-large",
    message: "A file is at most 1 KB; index.html is 3 KB.",
  });
  expect(judgeManifest(manifest, "publish", { ...forward, publish: lowered, held })).toEqual({
    ok: true,
  });
  const over = Manifest.parse({ ...manifest, files: [...manifest.files, page("c.html", 3, 900)] });
  expect(judgeManifest(over, "publish", { ...forward, publish: lowered, held })).toEqual({
    ok: false,
    error: "too-large",
    message: "A revision's files total at most 4 KB; these total 4,400 bytes.",
  });
  expect(
    judgeManifest(over, "publish", { publish: lowered, held: () => false, rollback: true }),
  ).toEqual({ ok: true });
  // Holding more than a lowered artifactBytes refuses new bytes only, never a publish adding none.
  expect(artifactLimitExceeded(lowered, 9000, 0)).toBeUndefined();
  expect(artifactLimitExceeded(lowered, 9000, 1)).toBe(
    "An artifact stores at most 5 KB of distinct bytes; it holds 9 KB and these add 1 byte.",
  );
});

test("issues read as one sentence with a single closing period", () => {
  expect(
    listIssues([filesRefusal, { path: "manifest.entry", message: "entry names x.html" }]),
  ).toBe(
    "manifest.bindings: This host does not offer the files binding yet. Remove it from bindings; keep the app's own files in its database or its bundle; manifest.entry: entry names x.html.",
  );
});

test("a file's size must be its stored bytes' own; an unstored one is judged when it arrives", () => {
  const manifest = Manifest.parse({
    files: [page("index.html", 1, 10), page("big.html", 2, 1)],
    entry: "index.html",
  });
  const stored = new Map([
    [digest(1), 10],
    [digest(2), 26_000_000],
  ]);
  expect(sizeIssues(manifest, (d) => stored.get(d))).toEqual([
    { path: "manifest.files.1.size", message: "big.html is 26000000 bytes, not 1" },
  ]);
  expect(sizeIssues(manifest, () => undefined)).toEqual([]);
});

test("JSON a digest is taken over has no non-finite number and no lone surrogate", () => {
  // 1e400 parses as Infinity, which JSON.stringify would write as null: two requests, one digest.
  const parsed: unknown = JSON.parse('{"source":{"big":1e400,"list":[1,"ok"]}}');
  expect(jsonIssues(parsed, "manifest")).toEqual([
    { path: "manifest.source.big", message: "a number JSON can write, not Infinity or NaN" },
  ]);
  expect(jsonIssues({ ["\ud800"]: 1, ok: ["a\udc00b"] }, "manifest.source")).toEqual([
    { path: "manifest.source.�", message: "a key with no lone surrogate" },
    { path: "manifest.source.ok.0", message: "text with no lone surrogate" },
  ]);
  expect(jsonIssues({ fine: [1.5, "é😀", null, true] }, "manifest")).toEqual([]);
  expect(() => canonicalJson({ big: Infinity })).toThrow();
  expect(() => canonicalJson(["\ud800"])).toThrow();
});

test("the longest SQL statement is measured past comments, strings and trigger bodies", () => {
  expect(longestStatement("CREATE TABLE a (x TEXT);\nCREATE TABLE bb (y TEXT);")).toBe(25);
  // A semicolon inside a string, a comment or a trigger body does not end the statement.
  const quoted = "INSERT INTO a VALUES ('x;y'); -- note; here\nSELECT 1;";
  expect(longestStatement(quoted)).toBe("INSERT INTO a VALUES ('x;y');".length);
  const trigger =
    "CREATE TRIGGER t AFTER INSERT ON a BEGIN UPDATE b SET y = 1; DELETE FROM c; END;\nSELECT 1;";
  expect(longestStatement(trigger)).toBe(trigger.indexOf("\n"));
  const cased =
    "CREATE TEMP TRIGGER t AFTER INSERT ON a BEGIN UPDATE b SET y = CASE WHEN 1 THEN 2 END; END;\nSELECT 1;";
  expect(longestStatement(cased)).toBe(cased.indexOf("\n"));
  const huge = `INSERT INTO a VALUES ('${"x".repeat(limits.statementBytes)}');`;
  expect(statementLimitExceeded("migrations/0001_seed.sql", huge)).toContain("100 KB");
  expect(statementLimitExceeded("migrations/0000_init.sql", "CREATE TABLE a (x);")).toBeUndefined();
});

const code = (path: string, size: number) => ({
  path,
  digest: digest(path.length),
  size,
  type: "text/javascript",
});

const app = (sizes: number[]) =>
  Manifest.parse({
    files: [code("index.html", 10), ...sizes.map((size, i) => code(`server/m${i}.js`, size))],
    entry: "index.html",
    server: {
      main: "server/m0.js",
      modules: sizes.slice(1).map((_, i) => `server/m${i + 1}.js`),
      compatibilityDate: "2026-11-16",
    },
  });

test("server code together stays within the loader's 64 MiB", () => {
  expect(judgeManifest(app([limits.fileBytes, limits.fileBytes]), "publish", forward)).toEqual({
    ok: true,
  });
  expect(
    judgeManifest(app([limits.fileBytes, limits.fileBytes, limits.fileBytes]), "publish", forward),
  ).toMatchObject({ error: "too-large", message: expect.stringContaining("64 MiB") });
});

test("a rollback's stored registry is judged only on whether its actions still exist", () => {
  const stored = [
    // A name today's rule would refuse, and no description: a rollback copies it as stored.
    { name: "old tool with spaces", inputSchema: { type: "object" }, action: "artifact.read" },
    { name: "archive", inputSchema: { type: "object" }, action: "records.archive" },
    { inputSchema: { type: "object" } },
  ];
  expect(removedActions(stored)).toEqual([
    {
      tool: "archive",
      rule: "action",
      message: "Tool archive names records.archive, an action this host no longer defines.",
    },
    {
      rule: "action",
      message: "Tool without a name names undefined, an action this host no longer defines.",
    },
  ]);
});

test("a trigger body ends only at END after a statement, never at a column named end", () => {
  // Codex's case: NEW.end inside the body was read as the trigger's END, halving the measure.
  const trigger = `CREATE TRIGGER stamp AFTER INSERT ON slots BEGIN UPDATE slots SET note = NEW.end || '${"x".repeat(55_000)}'; UPDATE slots SET note = NEW.end || '${"y".repeat(55_000)}'; END;`;
  expect(utf8Length(trigger)).toBeGreaterThan(limits.statementBytes);
  expect(longestStatement(`${trigger}\nSELECT 1;`)).toBe(utf8Length(trigger));
  expect(statementLimitExceeded("migrations/0002_stamp.sql", trigger)).toContain("100 KB");
});
