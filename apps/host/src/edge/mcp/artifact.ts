import {
  createMcpHandler,
  McpServer,
  ProtocolError,
  ProtocolErrorCode,
} from "@modelcontextprotocol/server";
import { SkillsExtension } from "@modelcontextprotocol/server/ext/skills";
import {
  errorStatus,
  metaKeys,
  operation,
  parseArtifactId,
  revisionHeader,
  type ArtifactId,
  type ToolEntry,
} from "@bricole/protocol";
import { Hono, type Context } from "hono";
import type { CallToolResult } from "../../object/operations/serve";
import { listedTools, toolAnswer, type ListedTools } from "../../object/operations/stored-tools";
import { decode } from "../../object/operations/stored-wire";
import type { ActorCaller } from "../../object/rpc";
import { readBytes } from "../body";
import { artifactObject } from "../dispatch";
import type { HostEnv } from "../env";
import { authenticateBearer, authenticateMcp, callerOf } from "../identity/authenticate";
import { organizationHost } from "../identity/organization-policy";
import { artifactResource } from "../oauth/resources";
import { forwardTool, toolErrorText, toolRefusal, toolStepUp } from "../operations/tool-call";
import { errorResponse, invalidRequest, unauthenticated } from "../respond";
import {
  mcpInsufficientScope,
  mcpUnauthenticated,
  noResourceMetadata,
  protectedResource,
  serveMcp,
} from "./authoring";
import { skillSource } from "./skill";

/**
 * Each artifact's own agent surface: its MCP server at `/a/{id}/mcp` and the HTTP
 * transport of its tools at `/a/{id}/tools/{name}`. The platform answers tools/list itself from
 * the head's registry, listing only what this credential may call, and forwards tools/call through
 * the supervisor, which decides before any app code runs. Every answer names its revision.
 */
export const artifactMcp = new Hono<HostEnv>();

/** The most a tool call's arguments may weigh over HTTP, the same bound as callTool's on /api. */
const argumentBytes = operation("callTool").input.bodyBytes;

/** Where a caller of this artifact's own transports finds the tools it may call. */
const listing = "tools/list on its /mcp lists the tools you may call.";

/** A refusal as both transports carry it: the code, its sentence and recovery fields, and headers. */
function refusalBody(refused: Parameters<typeof toolRefusal>[0], name: string) {
  const { error, headers } = toolRefusal(refused, name, listing);
  const { error: code, message, ...fields } = error;
  return { code, message, fields, headers: { ...headers } };
}

/**
 * A registry entry as MCP lists it: its schemas as the app published them, which publish has held
 * to MCP's object schemas, and its action, pages and own keys back in `_meta`, where the app
 * declared them.
 */
function mcpTool(tool: ToolEntry) {
  return {
    name: tool.name,
    ...(tool.title === undefined ? {} : { title: tool.title }),
    description: tool.description,
    inputSchema: tool.inputSchema,
    ...(tool.outputSchema === undefined ? {} : { outputSchema: tool.outputSchema }),
    _meta: {
      ...tool.meta,
      [metaKeys.action]: tool.action,
      ...(tool.pages === undefined ? {} : { [metaKeys.pages]: tool.pages }),
    },
  };
}

const instructions =
  "This artifact's own tools, defined by its code. tools/list shows only the tools your credential may call, and each answer names the revision that ran it in _meta as bricole/revision. Platform operations on the artifact, such as reading it or its logs, are on the authoring server at /mcp.";

/** Where the artifact names a skill, how to read it: skills/list, or this note for older clients. */
const skillNote =
  " Its skill, how to use this artifact, is served as an MCP skill: skills/list names it, and resources/read reads it.";

function serverFor(
  c: Context<HostEnv>,
  artifact: ArtifactId,
  caller: ActorCaller,
  listed: ListedTools,
): McpServer {
  const mcp = new McpServer(
    { name: "bricole-artifact", title: "Bricole artifact tools", version: "1" },
    {
      // The platform sends no list_changed: a client sees a publish in each answer's revision.
      capabilities: {
        tools: { listChanged: false },
        ...(listed.skill === undefined ? {} : { resources: { listChanged: false } }),
      },
      instructions: listed.skill === undefined ? instructions : instructions + skillNote,
    },
  );
  // The platform answers the tools methods itself, from the head's registry, and
  // the skill the head names through the Skills extension.
  const { server } = mcp;
  if (listed.skill !== undefined)
    new SkillsExtension({ source: skillSource(c.env, artifact, caller, listed.skill) }).attach(mcp);
  server.setRequestHandler("tools/list", async () => ({
    tools: listed.tools.map(mcpTool),
    _meta: { [metaKeys.revision]: listed.revision },
  }));
  server.setRequestHandler("tools/call", async (request) => {
    const { name } = request.params;
    const result = await forwardTool(
      c.env,
      artifact,
      caller,
      name,
      request.params.arguments ?? {},
      new URL(c.req.url),
    );
    if (!result.ok) {
      if (result.error.error === "unknown-tool")
        throw new ProtocolError(ProtocolErrorCode.InvalidParams, `Unknown tool: ${name}`);
      const { code, message, fields } = refusalBody(result.error, name);
      return {
        isError: true,
        content: [{ type: "text" as const, text: message }],
        structuredContent: { error: code, message, ...fields },
        _meta: { [metaKeys.status]: errorStatus(code) },
      };
    }
    const { revision, content, structuredContent, isError } = decode(toolAnswer, result.value);
    return {
      // The app's own content, passed on as it sent it.
      content: [...content] as { type: "text"; text: string }[],
      ...(structuredContent === undefined ? {} : { structuredContent: { ...structuredContent } }),
      ...(isError ? { isError: true } : {}),
      _meta: { [metaKeys.revision]: revision },
    };
  });
  return mcp;
}

artifactMcp.get("/.well-known/oauth-protected-resource/a/:artifactId/mcp", (c) => {
  if (organizationHost(c.env)) return noResourceMetadata();
  const artifact = parseArtifactId(c.req.param("artifactId"));
  if (!artifact.ok) return noArtifact();
  const { origin } = new URL(c.req.url);
  return c.json(
    protectedResource(origin, artifactResource(origin, artifact.value), "Bricole artifact tools"),
  );
});

const noArtifact = () =>
  errorResponse(
    "not-found",
    "No artifact with this ID is shared with you. Check the ID, or ask its owner to grant you a role.",
  );

artifactMcp.all("/a/:artifactId/mcp", async (c) => {
  const artifact = parseArtifactId(c.req.param("artifactId"));
  if (!artifact.ok) return noArtifact();
  // The credential is judged before MCP runs: a live pat_ token or an OAuth token for this
  // artifact's resource, never a browser session.
  const resource = artifactResource(new URL(c.req.url).origin, artifact.value);
  // A token is valid here only if a consent bound it to exactly this resource, which needed the
  // artifact to exist and be shared with its person, so nothing is looked up before it is checked.
  const auth = await authenticateMcp(c, resource, resource);
  if (auth === undefined) return mcpUnauthenticated(c, resource);
  const caller = callerOf(auth);
  // The grant and artifact.read's scope are decided before MCP runs too, so an ungranted caller
  // learns nothing of the server, and a sign-in without bricole:read steps up before it lists any
  // tool or reads the skill.
  const listed = await artifactObject(c.env, artifact.value).listTools(caller, {});
  if (!listed.ok)
    return listed.error.error === "insufficient_scope"
      ? mcpInsufficientScope(c, resource, listed.error.scopes)
      : noArtifact();
  const tools = decode(listedTools, listed.value);
  const handler = createMcpHandler(() => serverFor(c, artifact.value, caller, tools), {
    onerror: (error) => console.error("artifact MCP failed", error),
  });
  return serveMcp(
    c,
    auth,
    resource,
    (request) => handler.fetch(request),
    // The step-up decision before dispatch, made by the supervisor without entering
    // app code. Anything else goes through the SDK, where the supervisor decides again as the call
    // runs; a publish or role change between the two answers its refusal as a tool error.
    (call) => toolStepUp(c.env, artifact.value, caller, call.name),
  );
});

/** The arguments of an HTTP tool call: a JSON object, or none at all. */
async function argumentsOf(
  request: Request,
): Promise<{ ok: true; value: Record<string, unknown> } | { ok: false; error: Response }> {
  if (request.headers.get("Content-Length") === "0" || request.body === null)
    return { ok: true, value: {} };
  const read = await readBytes(request, argumentBytes);
  if (!read.ok)
    return {
      ok: false,
      error:
        read.error === "too-large"
          ? errorResponse("too-large", "A tool call's arguments are at most 1 MiB of JSON.")
          : invalidRequest("Send the tool's arguments as a JSON object, with Content-Length."),
    };
  let parsed: unknown = {};
  try {
    if (read.value.byteLength > 0) parsed = JSON.parse(new TextDecoder().decode(read.value));
  } catch {
    parsed = undefined;
  }
  return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
    ? { ok: true, value: parsed as Record<string, unknown> }
    : {
        ok: false,
        error: invalidRequest("The request body must be the tool's arguments as a JSON object."),
      };
}

artifactMcp.post("/a/:artifactId/tools/:name", async (c) => {
  const auth = await authenticateBearer(c);
  if (auth === undefined) return unauthenticated();
  const artifact = parseArtifactId(c.req.param("artifactId"));
  if (!artifact.ok) return noArtifact();
  const name = c.req.param("name");
  const args = await argumentsOf(c.req.raw);
  if (!args.ok) return args.error;
  // An organization's token may have ended while the arguments arrived.
  if (organizationHost(c.env) && (await authenticateBearer(c)) === undefined)
    return unauthenticated();

  const result: CallToolResult = await forwardTool(
    c.env,
    artifact.value,
    callerOf(auth),
    name,
    args.value,
    new URL(c.req.url),
  );
  if (!result.ok) {
    const { code, message, fields, headers } = refusalBody(result.error, name);
    return errorResponse(code, message, fields, headers);
  }
  const { revision, content, structuredContent, isError } = decode(toolAnswer, result.value);
  const named = { [revisionHeader]: String(revision) };
  if (isError) {
    return errorResponse(
      "tool-error",
      toolErrorText(name, content),
      structuredContent === undefined ? {} : { detail: structuredContent },
      named,
    );
  }
  return Response.json(
    { content, ...(structuredContent === undefined ? {} : { structuredContent }) },
    { headers: named },
  );
});
