import { z } from "zod";
import { ApiDescription, Discovery } from "../discovery";
import { EventEnvelope, PresentList, PublishEventRequest } from "../events";
import { ArtifactId } from "../ids";
import { LogPage, Page, RowPage, TableList } from "../inspect";
import { ArtifactList, ListArtifactsQuery } from "../listing";
import { ToolCalled, ToolName } from "../tools";
import { define } from "./definition";

// The agent operations: describing the API, finding artifacts and what may be done on one,
// publishing events, reading an artifact's storage and logs, and calling its own tools.

const artifact = z.object({ artifact: ArtifactId });
const refusals = [
  "unauthenticated",
  "insufficient_scope",
  "not-found",
  "forbidden",
  "invalid-request",
  "unavailable",
] as const;

export const describe = define({
  name: "describe",
  tool: null,
  gate: { kind: "public" },
  scope: null,
  http: { method: "GET", path: "/api" },
  input: {},
  responses: [{ when: "always", status: 200, body: { kind: "json", schema: ApiDescription } }],
  errors: ["unavailable"],
  description:
    "Describe the API: the host release, how each kind of agent authenticates, where the authoring MCP server and each artifact's discovery live, every platform operation, and the limits this host enforces, by the keys the operations' descriptions name. Needs no credential. It has no MCP tool: MCP's server/discover on /mcp answers the authoring server's protocol versions, capabilities and instructions instead, and needs a credential like every /mcp request: a pat_ token, or an OAuth access token for /mcp that an MCP client gets by signing its person in.",
});

export const listArtifacts = define({
  name: "listArtifacts",
  tool: "list_artifacts",
  gate: { kind: "rows", action: "artifact.read" },
  scope: "bricole:read",
  http: { method: "GET", path: "/api/artifacts" },
  input: { query: ListArtifactsQuery },
  responses: [{ when: "one page", status: 200, body: { kind: "json", schema: ArtifactList } }],
  errors: ["unauthenticated", "insufficient_scope", "forbidden", "invalid-request", "unavailable"],
  description:
    "List the artifacts you own (relation owned) or that are shared with you in any other role (shared): {artifacts: [{id, title, revision, role, owners, since, updated, preview?, properties}], nextCursor}. since is when you got the artifact; updated is when its current head was published. sort updated (the default) lists the most recently published first, sort created the most recently got first. preview, present when the head serves a preview image, is the host-relative URL that serves it, as read_preview does; for an instance on a base, that is its own preview unless the base revision it serves ships the same path, otherwise the base's cover, from creation on. base, present when the head runs on another artifact's app, is {artifact} naming that artifact; ask with base=art_… to list only the instances of one base. While nextCursor is not null, ask again with cursor set to it and the same sort, even after a short page. Filter by up to 20 repeated property arguments: key, !key, or key=value (AND across keys, OR among values for one key). A whitespace-only value is invalid. A newly created or shared artifact can take a moment to appear. The shell relays a page's listing with header Bricole-From-Artifact naming the page's artifact: such a listing takes only a browser session, is forbidden unless the viewer or an admin allowed that page to list the scope its head asks for now (for an instance on a base, the scope of the base revision it serves), lists only artifacts within that scope, narrowed by property, and never lists the page itself.",
});

export const discover = define({
  name: "discover",
  tool: "inspect_artifact",
  legacyTool: "discover",
  gate: { kind: "artifact", action: "artifact.read" },
  scope: "bricole:read",
  http: { method: "GET", path: "/api/artifacts/{artifact}/operations" },
  input: { path: artifact },
  responses: [
    {
      when: "what this credential may do here",
      status: 200,
      body: { kind: "json", schema: Discovery },
    },
  ],
  errors: [...refusals],
  description:
    "List what your credential may do on this artifact now: its platform operations, and where its head declares them, its own tools and its event stream. artifact.revision is the head; poll it to notice a publish. Ask again after your role changes. Over MCP and bricole call, operations lists only the callable tool names; the artifact's own tools retain their schemas. GET /a/{id} answers as HTTP does to a client that does not ask for HTML.",
});

export const publishEvent = define({
  name: "publishEvent",
  tool: "publish_event",
  gate: { kind: "artifact", action: "data.write" },
  scope: "bricole:write",
  requires: "live",
  http: { method: "POST", path: "/api/artifacts/{artifact}/events" },
  input: { path: artifact, body: PublishEventRequest },
  responses: [
    { when: "accepted and delivered", status: 200, body: { kind: "json", schema: EventEnvelope } },
  ],
  errors: [...refusals, "csrf", "live-off"],
  description:
    "Publish an event to everyone subscribed to the artifact's stream: {channel, event}, an app channel of up to 64 characters and at most 16 KiB of JSON. The answer is the envelope subscribers received, stamped with at. Only where the head declares live; otherwise 409 live-off. The platform's own channel, bricole, is refused. Delivery is at most once and nothing is replayed.",
});

export const listPresence = define({
  name: "listPresence",
  tool: "list_presence",
  gate: { kind: "artifact", action: "people.list" },
  scope: "bricole:read",
  requires: "live",
  http: { method: "GET", path: "/api/artifacts/{artifact}/presence" },
  input: { path: artifact },
  responses: [
    { when: "who is here now", status: 200, body: { kind: "json", schema: PresentList } },
  ],
  errors: [...refusals, "live-off"],
  description:
    "List who has the artifact open now: each person or agent with an open event stream that has shared a presence state, once however many pages they hold, as {id, label, kind}, sorted by label. A page that never shares presence is not listed, and one is gone once its stream closes. Read it again to follow arrivals; nothing is stored. Only where the head declares live; otherwise 409 live-off.",
});

export const inspectStorage = define({
  name: "inspectStorage",
  tool: "inspect_storage",
  gate: { kind: "artifact", action: "artifact.publish" },
  scope: "bricole:write",
  http: { method: "GET", path: "/api/artifacts/{artifact}/storage" },
  input: { path: artifact },
  responses: [{ when: "the tables", status: 200, body: { kind: "json", schema: TableList } }],
  errors: [...refusals],
  description:
    "List the tables of the artifact's own database, with their columns. Read-only, for whoever may publish it. An artifact without a database binding answers an empty list.",
});

export const readRows = define({
  name: "readRows",
  tool: "read_rows",
  gate: { kind: "artifact", action: "artifact.publish" },
  scope: "bricole:write",
  http: { method: "GET", path: "/api/artifacts/{artifact}/storage/{table}" },
  input: { path: artifact.extend({ table: z.string().min(1).max(128) }), query: Page },
  responses: [{ when: "one page", status: 200, body: { kind: "json", schema: RowPage } }],
  errors: [...refusals],
  description:
    'Page one table\'s rows in a stable order: limit 1 to 100, default 50, and cursor from nextCursor. Read-only, and no SQL is accepted. A BLOB reads as {"base64": "…"}. Writing rows goes through the artifact\'s own tools.',
});

export const readLogs = define({
  name: "readLogs",
  tool: "read_logs",
  gate: { kind: "artifact", action: "artifact.publish" },
  scope: "bricole:write",
  http: { method: "GET", path: "/api/artifacts/{artifact}/logs" },
  input: { path: artifact, query: Page },
  responses: [{ when: "one page", status: 200, body: { kind: "json", schema: LogPage } }],
  errors: [...refusals],
  description:
    "Page what the artifact's code logged and its uncaught failures, newest first: {seq, at, level, message, tool?}, tool naming the call that made it. The newest retention.logEntries entries are kept, none older than retention.logAgeSeconds, both of which GET /api answers under limits. An entry with source \"page\" is an uncaught error a viewer's browser reported from the page, with the revision it was loaded from, and the newest retention.pageLogEntries of those are kept apart.",
});

export const callTool = define({
  name: "callTool",
  tool: "call_artifact_tool",
  legacyTool: "call_tool",
  // The floor every tool shares: the tool's own declared action decides each call.
  gate: { kind: "artifact", action: "artifact.read" },
  scope: "bricole:read",
  http: { method: "POST", path: "/api/artifacts/{artifact}/tools/{name}" },
  input: {
    path: artifact.extend({ name: ToolName }),
    body: z.looseObject({}),
    bodyArgument: "arguments",
    bodyBytes: 1024 * 1024,
  },
  responses: [
    { when: "the tool answered", status: 200, body: { kind: "json", schema: ToolCalled } },
  ],
  errors: [...refusals, "csrf", "too-large", "tool-error", "app-error"],
  description:
    "Call one of the artifact's own tools as yourself: name is the tool and arguments its input, which over HTTP is the whole body, at most 1 MiB of JSON, or none for no arguments. First run inspect_artifact on the artifact: its tools.list names each tool you may call, with its description and inputSchema. Each call is decided as the artifact's own /a/{id}/mcp decides it, by the action the tool declares, your role, then your scopes: an unknown tool answers not-found and one your role does not allow forbidden. The answer is the tool's content and structuredContent, with the revision whose code ran it. A tool that answers an error is 422 tool-error with its text; code that fails is 502 app-error with the revision. The shell relays a call from another artifact's page with header Bricole-From-Artifact naming that artifact: such a call takes only a browser session, and a tool its artifact has not opted in with _meta[\"bricole/pages\"]: true on a read tool answers forbidden.",
});
