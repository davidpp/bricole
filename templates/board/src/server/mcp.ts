// The board's POST /mcp: a stateless MCP server with two tools. The platform answers
// discovery and tools/list to callers from its registry and forwards only tools/call here, after
// checking each tool's action against the caller's role. tools/list is still answered, without
// touching the request's identity or the database, because the build calls it with no host.
import { tools } from "./tools";

/** What one tool call answers: a JSON value, or a sentence for the caller when it is refused. */
export type ToolResult =
  | { ok: true; value: Record<string, unknown> }
  | { ok: false; message: string };
export type CallTool = (name: string, args: Record<string, unknown>) => Promise<ToolResult>;

const protocolVersion = "2026-07-28";
const serverInfo = { name: "team-board", version: "0.1.0" };

type Id = string | number | null;
const reply = (id: Id, result: unknown) => Response.json({ jsonrpc: "2.0", id, result });
const failure = (id: Id, code: number, message: string) =>
  Response.json({ jsonrpc: "2.0", id, error: { code, message } });

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function answerMcp(request: Request, callTool: CallTool): Promise<Response> {
  let message: unknown;
  try {
    message = await request.json();
  } catch {
    return failure(null, -32700, "The body is not JSON.");
  }
  if (!isRecord(message) || message["jsonrpc"] !== "2.0" || typeof message["method"] !== "string")
    return failure(null, -32600, "Send one JSON-RPC 2.0 request.");
  const { method } = message;
  const id = message["id"];
  // A notification has no id and gets no answer.
  if (id === undefined) return new Response(null, { status: 202 });
  if (typeof id !== "string" && typeof id !== "number" && id !== null)
    return failure(null, -32600, "A request id is a string or a number.");
  const params = isRecord(message["params"]) ? message["params"] : {};

  switch (method) {
    case "initialize":
    case "server/discover":
      return reply(id, { protocolVersion, capabilities: { tools: {} }, serverInfo });
    case "ping":
      return reply(id, {});
    case "tools/list":
      return reply(id, { tools });
    case "tools/call": {
      const name = params["name"];
      const args = params["arguments"] ?? {};
      if (typeof name !== "string" || !tools.some((tool) => tool.name === name))
        return failure(id, -32602, `Unknown tool: ${String(name)}.`);
      if (!isRecord(args)) return failure(id, -32602, "arguments is an object.");
      const result = await callTool(name, args);
      return reply(
        id,
        result.ok
          ? {
              content: [{ type: "text", text: JSON.stringify(result.value) }],
              structuredContent: result.value,
            }
          : { content: [{ type: "text", text: result.message }], isError: true },
      );
    }
    default:
      return failure(id, -32601, `This server answers tools/list and tools/call, not ${method}.`);
  }
}
