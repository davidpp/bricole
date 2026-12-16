import { expect, test } from "bun:test";
import { Role, type Action, type ToolRegistry } from "@bricole/protocol";
import { effectiveActions, type Credential } from "../../domain/actions";
import { answerOf, decideTool, registryOf, visibleTools } from "./stored-tools";

const registry: ToolRegistry = [
  {
    name: "report_request",
    description: "Reads.",
    inputSchema: { type: "object" },
    action: "artifact.read",
  },
  {
    name: "write_note",
    description: "Writes.",
    inputSchema: { type: "object" },
    action: "data.write",
  },
  {
    name: "reset_all",
    description: "Owners.",
    inputSchema: { type: "object" },
    action: "data.writeAll",
  },
];
const token: Credential = { kind: "service-token" };
const readOnly: Credential = {
  kind: "delegated",
  tokenScopes: ["bricole:read"],
  connectionScopes: ["bricole:read", "bricole:write"],
};
const names = (tools: { name: string }[]) => tools.map((tool) => tool.name);

const listed = (role: Role | undefined, credential: Credential) =>
  names(visibleTools(registry, effectiveActions(role, credential)));

test("a caller is listed only the tools its role and scopes let it call", () => {
  expect(listed("viewer", token)).toEqual(["report_request"]);
  expect(listed("contributor", token)).toEqual(["report_request", "write_note"]);
  expect(listed("owner", token)).toEqual(names(registry));
  expect(listed("owner", readOnly)).toEqual(["report_request"]);
  expect(listed(undefined, token)).toEqual([]);
});

test("a tool is listed exactly when a call to it would pass, for every role and credential", () => {
  for (const role of [undefined, ...Role.options])
    for (const credential of [token, readOnly])
      for (const tool of registry)
        expect(listed(role, credential).includes(tool.name)).toBe(
          decideTool(registry, tool.name, role, credential, []).ok,
        );
});

test("a stored entry today's schema refuses is never offered, and the rest keep their order", () => {
  const stored: unknown[] = [
    {
      name: "read_pantry",
      description: "Reads.",
      inputSchema: { type: "object" },
      action: "artifact.read",
    },
    { name: "broken", description: "No action declared.", inputSchema: { type: "object" } },
    {
      name: "list_rows",
      description: "Rows.",
      inputSchema: { type: "object" },
      outputSchema: { type: "array" },
      action: "artifact.read",
    },
    {
      name: "add_item",
      description: "Adds.",
      inputSchema: { type: "object" },
      action: "data.write",
    },
  ];
  expect(names(registryOf(stored))).toEqual(["read_pantry", "add_item"]);
  const reader = new Set<Action>(["artifact.read"]);
  expect(names(visibleTools(registryOf(stored), reader))).toEqual(["read_pantry"]);
});

const error = (result: ReturnType<typeof decideTool>) => (result.ok ? "ok" : result.error);

test("a call is refused in order: no grant, unknown tool, role, then scope", () => {
  expect(error(decideTool(registry, "nope", undefined, token, []))).toEqual({ error: "not-found" });
  expect(error(decideTool(registry, "nope", "viewer", token, []))).toEqual({
    error: "unknown-tool",
  });
  expect(error(decideTool(registry, "write_note", "viewer", token, []))).toEqual({
    error: "forbidden",
    role: "viewer",
  });
  // Role before scope: a viewer's read-only token is still refused for the role.
  expect(error(decideTool(registry, "write_note", "viewer", readOnly, []))).toEqual({
    error: "forbidden",
    role: "viewer",
  });
  expect(error(decideTool(registry, "write_note", "editor", readOnly, []))).toEqual({
    error: "insufficient_scope",
    scopes: ["bricole:write"],
  });
  const allowed = decideTool(registry, "report_request", "viewer", token, []);
  expect(allowed.ok && allowed.value.tool.name).toBe("report_request");
});

test("only a well-formed tools/call result is an answer; anything else says why", () => {
  expect(answerOf({ content: [{ type: "text", text: "ok" }] })).toEqual({
    ok: true,
    value: { content: [{ type: "text", text: "ok" }], isError: false },
  });
  expect(answerOf({ content: [], structuredContent: { n: 1 }, isError: true })).toEqual({
    ok: true,
    value: { content: [], structuredContent: { n: 1 }, isError: true },
  });
  for (const malformed of [
    {},
    { content: "text" },
    { content: [1] },
    { content: [], structuredContent: [1] },
    { content: [], isError: "yes" },
    { content: [], isError: null },
  ])
    expect(answerOf(malformed).ok).toBe(false);
});

test("a call relayed from a page reaches only an opted-in read tool, after the grant and the name", () => {
  const opted: ToolRegistry = [
    ...registry,
    {
      name: "read_shared",
      description: "Reads, for pages.",
      inputSchema: { type: "object" },
      action: "artifact.read",
      pages: true,
    },
  ];
  const session: Credential = { kind: "session" };
  expect(error(decideTool(opted, "read_shared", undefined, session, [], true))).toEqual({
    error: "not-found",
  });
  expect(error(decideTool(opted, "nope", "viewer", session, [], true))).toEqual({
    error: "unknown-tool",
  });
  expect(error(decideTool(opted, "report_request", "viewer", session, [], true))).toEqual({
    error: "not-for-pages",
  });
  expect(error(decideTool(opted, "write_note", "owner", session, [], true))).toEqual({
    error: "not-for-pages",
  });
  expect(decideTool(opted, "read_shared", "viewer", session, [], true).ok).toBe(true);
  const records: ToolRegistry = [{ ...opted.at(-1)!, name: "read_records", action: "data.read" }];
  expect(decideTool(records, "read_records", "viewer", session, [], true).ok).toBe(true);
  // Without the header nothing changes.
  expect(decideTool(opted, "report_request", "viewer", session, []).ok).toBe(true);
});
