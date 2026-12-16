// The probe app's second build: the same kind of fictional report, served through the official
// MCP SDK's createMcpHandler, so the platform's own requests to an app's /mcp meet a real server.
import { createMcpHandler, Server } from "@modelcontextprotocol/server";

const tools = [
  {
    name: "report_request",
    description: "Report the header names and bricole-* headers that reached the app's /mcp.",
    inputSchema: { type: "object", properties: {} },
    _meta: { "bricole/action": "artifact.read" },
  },
  {
    name: "echo_note",
    description: "Answer the fictional text it was given, and log that it did.",
    inputSchema: {
      type: "object",
      properties: { text: { type: "string" } },
      required: ["text"],
    },
    _meta: { "bricole/action": "data.write" },
  },
];

function serverFor(request) {
  const server = new Server(
    { name: "probe-sdk-app", version: "1" },
    { capabilities: { tools: {} } },
  );
  server.setRequestHandler("tools/list", async () => ({ tools }));
  server.setRequestHandler("tools/call", async (call) => {
    if (call.params.name === "report_request") {
      const report = {
        headerNames: [...request.headers.keys()].toSorted(),
        bricole: Object.fromEntries(
          [...request.headers].filter(([name]) => name.startsWith("bricole-")),
        ),
      };
      return {
        content: [{ type: "text", text: JSON.stringify(report) }],
        structuredContent: report,
      };
    }
    if (call.params.name === "echo_note") {
      const text = String(call.params.arguments?.text ?? "");
      console.log(`echoed a fictional note of ${text.length} characters`);
      return { content: [{ type: "text", text }], structuredContent: { text } };
    }
    return { isError: true, content: [{ type: "text", text: `No tool ${call.params.name}.` }] };
  });
  return server;
}

export default {
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname !== "/mcp") return Response.json({ probe: "sdk", path: url.pathname });
    return createMcpHandler(() => serverFor(request)).fetch(request);
  },
};
