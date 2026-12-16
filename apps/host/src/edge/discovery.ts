import {
  apiEntry,
  discoveryEntry,
  operations,
  type ApiDescription,
  type Discovery,
} from "@bricole/protocol";
import type { Limits } from "@bricole/protocol/limits";
import type { Discoverable } from "../object/operations/discover";
// Bundled at build time, so the deployed Worker carries the version its release tag names.
import host from "../../package.json" with { type: "json" };

// Both discovery answers, generated from the operation definitions so nothing is described twice:
// GET /api for anyone, and one artifact's operations for one credential.

/**
 * GET /api: how to authenticate, where the surfaces live, the limits this host enforces, and every
 * platform operation.
 */
export function describeApi(limits: Limits): ApiDescription {
  return {
    name: "Bricole",
    release: host.version,
    authentication: {
      agents:
        "Send Authorization: Bearer pat_… with an agent token. The operator issues tokens; each belongs to one actor and acts with that actor's grants. The same token works on /api and on the MCP servers. An MCP client acting for a person signs them in instead, through OAuth: each MCP server's 401 names its metadata, and the access token it gets works only at that one server, never on /api.",
      browsers:
        'GET /auth/sign-in?next=<path> starts browser sign-in. After authentication the host sets a session cookie and returns to the requested path. A browser that changes an artifact also sends X-Bricole-CSRF with the token a host page carries in <meta name="bricole-csrf">, from this host\'s origin.',
    },
    mcp: "/mcp, one MCP server for these operations. Each operation with a tool answers there as that tool, with the same inputs flattened into one arguments object and the same answers.",
    discovery:
      "GET /api/artifacts/{id}/operations lists what your credential may do on one artifact now, with each operation's method, path, body schema and what else to send. GET /a/{id} answers the same to a client that does not ask for HTML.",
    limits,
    operations: operations.map(apiEntry),
  };
}

/**
 * One artifact's discovery for one credential: each artifact operation whose action the caller
 * holds and whose `requires` the head declares, in the definitions' order, with this artifact's
 * ID in its path. The `events` link appears only where the head declares live. Tools are added by
 * whoever reads the registry.
 */
export function discoveryAnswer(found: Discoverable, actor: Discovery["actor"]): Discovery {
  const live = found.bindings.includes("live");
  return {
    artifact: found.artifact,
    actor,
    role: found.role,
    operations: operations
      .filter(
        (definition) =>
          definition.gate.kind === "artifact" &&
          found.actions.has(definition.gate.action) &&
          ("requires" in definition ? found.bindings.includes(definition.requires) : true),
      )
      .map((definition) => discoveryEntry(definition, found.artifact.id)),
    ...(live ? { events: `/a/${found.artifact.id}/events` } : {}),
    ...(found.skill === undefined ? {} : { skill: { ...found.skill } }),
  };
}

const tooled: ReadonlySet<string> = new Set(
  operations.filter((definition) => definition.tool !== null).map(({ name }) => name),
);

/**
 * A discovery as the authoring /mcp answers it: each operation with a tool without its `input`,
 * which the client already holds from tools/list. The artifact's own `tools.list`
 * stays whole, because the client has no other copy of it.
 */
export function discoveryOverMcp(discovery: Discovery): Discovery {
  return {
    ...discovery,
    operations: discovery.operations.map(({ input, ...entry }) =>
      tooled.has(entry.name) ? entry : { ...entry, input },
    ),
  };
}
