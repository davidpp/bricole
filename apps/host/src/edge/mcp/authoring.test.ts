import { expect, test } from "bun:test";
import { metaKeys, operations } from "@bricole/protocol";
import { roleActions } from "../../domain/actions";
import { authoring, instructions } from "./authoring";

const artifact = `art_${"a".repeat(26)}`;

// Only the directory and artifact bindings are stand-ins. Requests pass through the
// SDK, including its argument decoding, and a rejected call must not reach storage.
function client() {
  let visits = 0;
  const env = {
    DIRECTORY: {
      idFromName: () => ({}),
      get: () => ({
        actorForToken: async () => ({
          id: `act_${"b".repeat(26)}`,
          token: `tok_${"c".repeat(26)}`,
          label: "Avery Fictional",
          hostRole: "creator",
          canCreate: true,
        }),
      }),
    },
    ARTIFACTS: {
      idFromName: () => ({}),
      get: () => {
        visits++;
        return {
          discover: async () => ({
            ok: true,
            value: {
              artifact: { id: artifact, title: "Test garden", revision: 2 },
              role: "owner",
              actions: roleActions.owner,
              bindings: ["live"],
              shareLinkMode: "private",
            },
          }),
        };
      },
    },
  } as unknown as Env;
  const send = async (method: string, params: Record<string, unknown>) => {
    const version = "2026-07-28";
    const response = await authoring.request(
      "https://host.example/mcp",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer pat_${"t".repeat(43)}`,
          Accept: "application/json, text/event-stream",
          "Content-Type": "application/json",
          "MCP-Protocol-Version": version,
          "Mcp-Method": method,
          ...(typeof params["name"] === "string" ? { "Mcp-Name": params["name"] } : {}),
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method,
          params: {
            ...params,
            _meta: {
              "io.modelcontextprotocol/protocolVersion": version,
              "io.modelcontextprotocol/clientCapabilities": {},
              "io.modelcontextprotocol/clientInfo": { name: "fictional-client", version: "1" },
            },
          },
        }),
      },
      env,
      { waitUntil() {} } as unknown as ExecutionContext,
    );
    expect(response.status).toBe(200);
    const body = await response.text();
    const data = body.match(/^data: (.+)$/m)?.[1] ?? body;
    return JSON.parse(data).result;
  };
  return {
    list: () => send("tools/list", {}),
    call: (name: string, args: Record<string, unknown>) =>
      send("tools/call", { name, arguments: { artifact, ...args } }),
    visits: () => visits,
  };
}

test("inspection names only tools in this agent's catalog, including through the old spelling", async () => {
  const agent = client();
  const catalog = await agent.list();
  // Keep the full creator catalog below the size of the previous transport-heavy listing.
  expect(JSON.stringify({ tools: catalog.tools }).length).toBeLessThan(34_000);
  const names = catalog.tools.map((tool: { name: string }) => tool.name);
  expect(names).toContain("inspect_artifact");
  expect(names).not.toContain("list_actors");
  for (const definition of operations)
    if ("legacyTool" in definition) expect(names).not.toContain(definition.legacyTool);
  const result = await agent.call("inspect_artifact", {});
  expect(result.structuredContent.operations).toContainEqual({ name: "read_artifact" });
  expect(result.structuredContent.operations).toContainEqual({ name: "list_comments" });
  for (const { name } of result.structuredContent.operations) expect(names).toContain(name);
  expect((await agent.call("discover", {})).structuredContent).toEqual(result.structuredContent);
  expect(agent.visits()).toBe(2);
  expect(instructions).toContain("tools.list");
  expect(instructions).toContain("call_artifact_tool");
});

test("unrecognized restrictions stop sharing and publishing before the artifact is touched", async () => {
  const agent = client();
  for (const [name, key, args] of [
    ["set_share_link", "require_password", { enabled: true }],
    ["set_share_link", "expires_at", { enabled: true }],
    ["publish_revision", "dryRun", { expectedRevision: 2, manifest: { files: [] } }],
    ["publish", "dryRun", { expectedRevision: 2, manifest: { files: [] } }],
    ["set_website", "private", { revision: 2 }],
  ] as const) {
    const result = await agent.call(name, { ...args, [key]: "never echo this" });
    expect(result.isError).toBe(true);
    expect(result._meta[metaKeys.status]).toBe(400);
    expect(result.structuredContent).toMatchObject({
      error: "invalid-request",
      issues: [{ path: key }],
    });
    expect(result.content[0].text).toContain(key);
    expect(JSON.stringify(result)).not.toContain("never echo this");
  }
  const secret = `pat_${"s".repeat(43)}`;
  const rejected = await agent.call("set_share_link", { enabled: true, [secret]: true });
  expect(rejected.isError).toBe(true);
  expect(JSON.stringify(rejected)).not.toContain(secret);
  expect(agent.visits()).toBe(0);
});
