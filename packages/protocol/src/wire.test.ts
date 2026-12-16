import { expect, test } from "bun:test";
import { CreateActorRequest } from "./actors";
import {
  ArtifactRevision,
  CreateArtifactRequest,
  InlineContent,
  PublishAnswer,
  PublishRequest,
} from "./artifact";
import { ToolEntry, toolEntryOf, toolIssues } from "./tools";
import { AppMessage, ShellMessage } from "./channel";
import { CommentRequest, CommentTarget, ResolutionRequest } from "./comment";
import { PublishEventRequest } from "./events";
import { GrantRequest } from "./grants";
import { scopeFor } from "./primitives";

const revision = 1;
const requestKey = "parent-lunch-note-0001";
const comment = (target: unknown, body = "Pack lunch from home.") =>
  CommentRequest.safeParse({ revision, target, body, requestKey }).success;

test("a target with no selector is the whole artifact, and one with a part needs its label", () => {
  expect(comment({})).toBe(true);
  expect(comment({ path: "/week/2026-11-23" })).toBe(true);
  expect(comment({ part: { entity: "item-7f3a2c" }, label: "Renew passport · due Dec 3" })).toBe(
    true,
  );
  expect(comment({ part: { element: "s20" }, label: "Friday" })).toBe(true);
  expect(comment({ part: { entity: "item-7f3a2c" } })).toBe(false);
  expect(comment({ part: { element: "has space" }, label: "x" })).toBe(false);
  expect(comment({ part: { element: "a", entity: "b" }, label: "x" })).toBe(false);
  expect(comment({ path: "week" })).toBe(false);
  expect(comment({ kind: "paragraph" })).toBe(false);
});

const quoted = (text: object) => comment({ part: { element: "s20" }, label: "Friday", text });

test("a quote's offsets must span its words, in UTF-16 units", () => {
  expect(quoted({ exact: "ordered", prefix: "Lunch: ", suffix: ".", start: 7, end: 14 })).toBe(
    true,
  );
  expect(quoted({ exact: "ordered", prefix: "", suffix: "" })).toBe(true);
  // "🍎" is two UTF-16 code units, as String.prototype.length and browser selections count.
  expect(quoted({ exact: "🍎 day", prefix: "", suffix: "", start: 0, end: 6 })).toBe(true);
  expect(quoted({ exact: "🍎 day", prefix: "", suffix: "", start: 0, end: 5 })).toBe(false);
  expect(quoted({ exact: "ordered", prefix: "", suffix: "", start: 7 })).toBe(false);
  expect(quoted({ exact: "", prefix: "", suffix: "" })).toBe(false);
  expect(quoted({ exact: "x", prefix: "p".repeat(33), suffix: "" })).toBe(false);
});

test("a quote that splits a surrogate pair is refused, since it could not be stored as sent", () => {
  expect(quoted({ exact: "\udf4e lunch", prefix: "", suffix: "" })).toBe(false);
  expect(quoted({ exact: "🍎 lunch", prefix: "\ud83c", suffix: "" })).toBe(false);
  expect(quoted({ exact: "🍎 lunch", prefix: "", suffix: "" })).toBe(true);
});

test("a comment is a new thread or a reply, never both, and its body has text", () => {
  const reply = { revision, inReplyTo: `cmt_${"a".repeat(26)}`, body: "Agreed.", requestKey };
  expect(CommentRequest.safeParse(reply).success).toBe(true);
  expect(CommentRequest.safeParse({ ...reply, target: {} }).success).toBe(false);
  expect(CommentRequest.safeParse({ revision, body: "x", requestKey }).success).toBe(false);
  expect(comment({}, "  \n")).toBe(false);
  expect(comment({}, "x".repeat(10_001))).toBe(false);
});

test("a request key is required on comments and resolutions, and a UUID fits it", () => {
  expect(CommentRequest.safeParse({ revision, target: {}, body: "x" }).success).toBe(false);
  for (const key of [crypto.randomUUID(), "k".repeat(128)])
    expect(
      ResolutionRequest.safeParse({ resolved: true, expected: 0, requestKey: key }).success,
    ).toBe(true);
  for (const bad of ["short", "k".repeat(129), "has spaces in it ok", "ключ-ключ-ключ-ключ", 42])
    expect(
      ResolutionRequest.safeParse({ resolved: true, expected: 0, requestKey: bad }).success,
    ).toBe(false);
});

const digest = `sha256:${"0a".repeat(32)}`;
const page = {
  files: [{ path: "index.html", digest, size: 5, type: "text/html; charset=utf-8" }],
  entry: "index.html",
};

test("create takes a title and optionally a manifest, inline bytes and a request key", () => {
  expect(CreateArtifactRequest.safeParse({ title: "Week of Nov 23" }).success).toBe(true);
  expect(
    CreateArtifactRequest.safeParse({
      title: "Week",
      manifest: page,
      content: { [digest]: { utf8: "<p>" } },
    }).success,
  ).toBe(true);
  expect(CreateArtifactRequest.safeParse({ title: "   " }).success).toBe(false);
  expect(CreateArtifactRequest.safeParse({ title: "Week \ud83c" }).success).toBe(false);
  expect(CreateArtifactRequest.safeParse({ title: "Week", kind: "page" }).success).toBe(true);
  expect(Object.keys(CreateArtifactRequest.parse({ title: "Week", kind: "page" }))).toEqual([
    "title",
  ]);
});

test("publish needs a manifest; inline content is utf8 or base64 under a digest", () => {
  expect(PublishRequest.safeParse({ manifest: page }).success).toBe(true);
  expect(PublishRequest.safeParse({ title: "Week 2" }).success).toBe(false);
  expect(InlineContent.safeParse({ [digest]: { base64: "PHA+" } }).success).toBe(true);
  expect(InlineContent.safeParse({ [digest]: { base64: "not base64!" } }).success).toBe(false);
  expect(InlineContent.safeParse({ [digest]: { utf8: "x", base64: "eA==" } }).success).toBe(false);
  expect(InlineContent.safeParse({ "sha256:short": { utf8: "x" } }).success).toBe(false);
});

test("any role can be granted, owner included", () => {
  for (const role of ["viewer", "contributor", "editor", "owner"])
    expect(GrantRequest.safeParse({ role }).success).toBe(true);
  for (const role of ["reader", "commenter"])
    expect(GrantRequest.safeParse({ role }).success).toBe(false);
});

test("scopes follow actions: read-only actions read, sharing shares, the rest write", () => {
  expect(scopeFor("artifact.read")).toBe("bricole:read");
  expect(scopeFor("people.list")).toBe("bricole:read");
  expect(scopeFor("comments.read")).toBe("bricole:read");
  expect(scopeFor("grants.manage")).toBe("bricole:share");
  for (const action of [
    "comments.write",
    "comments.resolve",
    "data.write",
    "data.writeAll",
    "artifact.publish",
  ] as const)
    expect(scopeFor(action)).toBe("bricole:write");
});

test("no publisher sets the platform channel, and an event is at most 16 KiB", () => {
  expect(
    PublishEventRequest.safeParse({ channel: "items", event: { changed: ["a"] } }).success,
  ).toBe(true);
  expect(PublishEventRequest.safeParse({ channel: "bricole", event: {} }).success).toBe(false);
  expect(PublishEventRequest.safeParse({ channel: "x".repeat(65), event: {} }).success).toBe(false);
  expect(
    PublishEventRequest.safeParse({ channel: "items", event: "x".repeat(16 * 1024) }).success,
  ).toBe(false);
});

test("channel messages are claims the shell validates; none carries a body or author", () => {
  expect(
    AppMessage.safeParse({
      type: "comments.view",
      path: "/",
      anchors: [{ part: { element: "s1" }, label: "Intro" }],
    }).success,
  ).toBe(true);
  expect(
    AppMessage.safeParse({
      type: "comments.propose",
      target: { part: { entity: "item-1" }, label: "Item" },
    }).success,
  ).toBe(true);
  expect(AppMessage.safeParse({ type: "comments.show", comments: [] }).success).toBe(false);
  const reveal = { type: "comments.reveal", id: `cmt_${"a".repeat(26)}`, target: {} };
  expect(ShellMessage.safeParse({ ...reveal, request: "r1" }).success).toBe(true);
  // A shell older than comments.revealed names no request; the app still reveals.
  expect(ShellMessage.safeParse(reveal).success).toBe(true);
  expect(
    AppMessage.safeParse({ type: "comments.revealed", request: "r1", shown: false }).success,
  ).toBe(true);
  expect(AppMessage.safeParse({ type: "comments.revealed", request: "r1" }).success).toBe(false);
  expect(
    AppMessage.safeParse({ type: "comments.view", path: "/", anchors: [], reveals: true }).success,
  ).toBe(true);
  expect(CommentTarget.safeParse({ body: "x" }).success).toBe(false);
});

const actor = (body: object) => CreateActorRequest.safeParse(body);

test("an operator creates an actor with a trimmed label and a boolean canCreate", () => {
  expect(actor({ label: "  Sam Rivera " }).data).toEqual({ label: "Sam Rivera", canCreate: false });
  expect(actor({ label: "Sam", canCreate: true }).data).toEqual({ label: "Sam", canCreate: true });
  for (const bad of [
    { label: "Sam", canCreate: null },
    { label: "   " },
    { label: "x".repeat(201) },
    { label: "Sam \ud800" },
  ])
    expect(actor(bad).success).toBe(false);
});

// Codex review of 62420e5, finding 1: a tool list is judged at publish step 8, not by the wire.
const serverManifest = (tools: unknown) => ({
  files: [{ path: "server/index.js", digest, size: 5, type: "text/javascript" }],
  server: { main: "server/index.js", compatibilityDate: "2026-11-18" },
  mcp: true,
  tools,
});

test("a malformed build-time tool list passes the wire shape, so publish answers 422 tools-invalid", () => {
  const missingAction = [{ name: "read_items", description: "x", inputSchema: { type: "object" } }];
  const twice = [
    { name: "a", description: "x", inputSchema: { type: "object" }, action: "artifact.read" },
    { name: "a", description: "y", inputSchema: { type: "object" }, action: "artifact.read" },
  ];
  for (const tools of [missingAction, twice, [{ name: "bad name!" }]])
    expect(PublishRequest.safeParse({ manifest: serverManifest(tools) }).success).toBe(true);
  expect(PublishRequest.safeParse({ manifest: serverManifest("not a list") }).success).toBe(false);
  expect(toolIssues(missingAction)).toEqual([
    { tool: "read_items", rule: "action", message: expect.any(String) },
  ]);
  expect(toolIssues(twice).map((issue) => issue.rule)).toEqual(["unique"]);
  expect(
    toolIssues([
      {
        name: "bad name!",
        description: "x",
        inputSchema: { type: "object" },
        action: "data.write",
      },
    ]).map((issue) => issue.rule),
  ).toEqual(["name"]);
  expect(toolIssues(twice.slice(0, 1))).toEqual([]);
});

const withOutput = (outputSchema: unknown) => ({
  name: "list_items",
  description: "x",
  inputSchema: { type: "object" },
  outputSchema,
  action: "artifact.read",
});

test("a tool's output schema is an object schema, as MCP requires, and is kept as published", () => {
  for (const refused of [{ type: "array" }, { type: ["object", "null"] }, {}, [], "object"])
    expect(toolIssues([withOutput(refused)])).toEqual([
      { tool: "list_items", rule: "outputSchema", message: expect.any(String) },
    ]);
  // Keywords in the order the app wrote them, type last, nested schemas and extensions untouched.
  const published = {
    properties: { items: { type: "array", items: { type: "string" } } },
    required: ["items"],
    additionalProperties: false,
    "x-note": { kept: true },
    type: "object",
  };
  expect(toolIssues([withOutput(published)])).toEqual([]);
  const kept = ToolEntry.parse(withOutput(published)).outputSchema;
  expect(JSON.stringify(kept)).toBe(JSON.stringify(published));
});

test("a revision answers its tool registry when its manifest sets mcp", () => {
  const tools = [
    {
      name: "read_items",
      description: "x",
      inputSchema: { type: "object" },
      action: "artifact.read",
    },
  ];
  const answered = ArtifactRevision.parse({
    id: `art_${"a".repeat(26)}`,
    url: "http://localhost:8787/a/x",
    revision: 2,
    title: "Items",
    createdAt: "2026-11-22T12:00:00.000Z",
    author: { id: `act_${"b".repeat(26)}`, label: "Sam Rivera", kind: "agent" },
    manifest: serverManifest(tools),
    manifestDigest: digest,
    tools,
  });
  expect(answered.tools?.map((tool) => [tool["name"], tool["action"]])).toEqual([
    ["read_items", "artifact.read"],
  ]);
});

test("a revision stored before bases existed still reads back, with no base", () => {
  const stored = {
    id: `art_${"a".repeat(26)}`,
    url: "http://localhost:8787/a/x",
    revision: 4,
    title: "Field notes",
    createdAt: "2026-10-02T09:00:00.000Z",
    author: { id: `act_${"b".repeat(26)}`, label: "Sam Rivera", kind: "agent" },
    manifest: {
      files: [{ path: "index.html", digest, size: 10, type: "text/html" }],
      entry: "index.html",
    },
    manifestDigest: digest,
  };
  const answered = ArtifactRevision.parse(stored);
  expect(answered.base).toBeUndefined();
  expect(answered.manifest.base).toBeUndefined();
});

// Finding 7: a view path is relative to the artifact's own origin.
test("a view path is artifact-relative: never another origin", () => {
  for (const path of ["/", "/week/2026-11-23", "/items?state=open", "/a:b"]) {
    expect(comment({ path })).toBe(true);
    expect(AppMessage.safeParse({ type: "comments.view", path, anchors: [] }).success).toBe(true);
  }
  for (const path of [
    "//example.invalid/view",
    "/\\example.invalid",
    "https://example.invalid/",
    "week",
    "/x#frag",
    "/x\ny",
    "",
  ]) {
    expect(comment({ path })).toBe(false);
    expect(AppMessage.safeParse({ type: "comments.view", path, anchors: [] }).success).toBe(false);
  }
});

// A revision's registry is read back as it was stored, whatever rules produced it then.
test("a revision's tools keep every stored registry shape, unknown fields included", () => {
  const stored = [
    {
      name: "list items with an older name",
      inputSchema: { type: "object" },
      action: "artifact.read",
      annotations: { readOnlyHint: true },
    },
  ];
  const revisionBody = {
    id: `art_${"a".repeat(26)}`,
    url: "http://localhost:8787/a/x",
    revision: 3,
    title: "Items",
    createdAt: "2026-11-22T12:00:00.000Z",
    author: { id: `act_${"b".repeat(26)}`, label: "Sam Rivera", kind: "agent" },
    manifest: serverManifest(stored),
    manifestDigest: digest,
    tools: stored,
  };
  expect(ArtifactRevision.parse(revisionBody).tools).toEqual(stored);
  expect(
    PublishAnswer.parse({ ...revisionBody, migrations: { applied: [], ahead: [] } }).tools,
  ).toEqual(stored);
});

// A read tool may opt in for other artifacts' pages, and an app's own _meta is kept.
const pageTool = (meta: Record<string, unknown>) => ({
  name: "read_items",
  description: "Reads.",
  inputSchema: { type: "object" },
  _meta: { "bricole/action": "artifact.read", ...meta },
});

test("bricole/pages is kept on a read tool and refused on a write", () => {
  const read = pageTool({ "bricole/pages": true, "app/contract": "items/1" });
  expect(toolIssues([read])).toEqual([]);
  expect(toolEntryOf(read)).toEqual({
    name: "read_items",
    description: "Reads.",
    inputSchema: { type: "object" },
    action: "artifact.read",
    pages: true,
    meta: { "app/contract": "items/1" },
  });
  expect(ToolEntry.parse(toolEntryOf(read)).meta).toEqual({ "app/contract": "items/1" });
  expect(toolEntryOf(pageTool({ "bricole/pages": false }))).not.toHaveProperty("pages");
  const write = pageTool({ "bricole/action": "data.write", "bricole/pages": true });
  expect(toolIssues([write])).toEqual([
    { tool: "read_items", rule: "pages", message: expect.stringContaining("data.write") },
  ]);
  expect(toolIssues([pageTool({ "bricole/pages": "yes" })]).map((issue) => issue.rule)).toEqual([
    "pages",
  ]);
});

test("a data.read tool may opt in for pages like a legacy artifact.read one; another read-only action may not", () => {
  expect(toolIssues([pageTool({ "bricole/action": "data.read", "bricole/pages": true })])).toEqual(
    [],
  );
  expect(
    toolIssues([pageTool({ "bricole/action": "comments.read", "bricole/pages": true })]),
  ).toEqual([
    { tool: "read_items", rule: "pages", message: expect.stringContaining("comments.read") },
  ]);
});

test("a tool's own _meta over 1 KiB is refused; a build-time action still counts", () => {
  expect(toolIssues([pageTool({ "app/blob": "x".repeat(1100) })])).toEqual([
    { tool: "read_items", rule: "meta", message: expect.stringContaining("at most 1024") },
  ]);
  const built = {
    name: "a",
    description: "x",
    inputSchema: { type: "object" },
    action: "artifact.read",
  };
  expect(toolIssues([built])).toEqual([]);
});

test("the relay's channel messages round-trip, and a malformed one is refused", () => {
  const artifact = `art_${"b".repeat(26)}`;
  const messages = [
    { type: "tools.call", request: "r1", artifact, name: "read_items", arguments: { cursor: "c" } },
    { type: "artifacts.list", request: "r2" },
  ];
  for (const message of messages) expect(AppMessage.parse(message)).toEqual(message as never);
  const answers = [
    { type: "tools.result", request: "r1", ok: true, result: { content: [], revision: 3 } },
    { type: "tools.result", request: "r1", ok: false, error: "forbidden", message: "No." },
    {
      type: "artifacts.result",
      request: "r2",
      ok: true,
      artifacts: [{ id: artifact, title: "T" }],
    },
  ];
  for (const answer of answers) expect(ShellMessage.parse(answer)).toEqual(answer as never);
  expect(AppMessage.safeParse({ ...messages[0], request: "x".repeat(65) }).success).toBe(false);
  expect(AppMessage.safeParse({ ...messages[0], artifact: "nope" }).success).toBe(false);
  expect(ShellMessage.safeParse({ type: "tools.result", request: "r1", ok: true }).success).toBe(
    false,
  );
});
