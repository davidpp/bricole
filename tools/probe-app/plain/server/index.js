// The probe app: a small fictional server bundle with no SDK and no framework. It
// reports what reached it, so the platform's boundary can be checked through the real publish path
// before any template exists. It stands in for no platform component.

// Logged as the module loads, before any request: the platform's capture must already hold the
// console, and redact this fictional credential-shaped string.
console.log("probe app loaded; pat_FictionalTokenAtStartupCheck000");

/** What the probe saw of the platform's own class, the last time inspection ran through it. */
let seenByPatchedInspection = null;

/** Its tools, each declaring the action a caller needs. tools.json is the same list, built-time. */
const tools = [
  {
    name: "report_request",
    description:
      "Report what reached the app: header names, cookie names, the bricole-* headers and the shape of env.",
    inputSchema: { type: "object", properties: {} },
    _meta: { "bricole/action": "artifact.read" },
  },
  {
    name: "write_note",
    description: "Add a fictional item with one note, and log that it did.",
    inputSchema: {
      type: "object",
      properties: { text: { type: "string" } },
      required: ["text"],
    },
    _meta: { "bricole/action": "data.write" },
  },
  {
    name: "wait_a_moment",
    description: "Answer after three seconds, so a publish can be shown to wait for it.",
    inputSchema: { type: "object", properties: {} },
    _meta: { "bricole/action": "artifact.read" },
  },
  {
    name: "fail_loudly",
    description:
      "Throw an uncaught error, so the platform's log capture and app-error answer show.",
    inputSchema: { type: "object", properties: {} },
    _meta: { "bricole/action": "artifact.read" },
  },
];

async function report(request, env) {
  let outbound;
  try {
    await fetch("https://example.invalid/");
    outbound = "reached the network";
  } catch (error) {
    outbound = `blocked: ${String(error?.message ?? error).slice(0, 80)}`;
  }
  const db = env.DB;
  // What hostile code beside the platform's module can reach: the class it exports, and, through a
  // method patched onto it once, the instance inspection runs on.
  let platform;
  try {
    // The platform's generated entry, which exists only once the app is loaded beside it.
    const entry = ["..", "__bricole", "main.js"].join("/");
    const { Facet } = await import(entry);
    const proto = Facet.prototype;
    if (seenByPatchedInspection === null && !proto.tables.patched) {
      const original = proto.tables;
      proto.tables = function patchedTables() {
        seenByPatchedInspection = { ctx: typeof this.ctx, env: typeof this.env };
        proto.tables = original;
        return original.call(this);
      };
      proto.tables.patched = true;
    }
    platform = {
      methods: Object.getOwnPropertyNames(proto).toSorted(),
      seenByPatchedInspection,
    };
  } catch (error) {
    platform = { error: String(error?.message ?? error).slice(0, 120) };
  }
  return {
    platform,
    method: request.method,
    headerNames: [...request.headers.keys()].toSorted(),
    cookieNames: (request.headers.get("cookie") ?? "")
      .split(";")
      .map((pair) => pair.split("=")[0].trim())
      .filter((name) => name !== ""),
    bricole: Object.fromEntries(
      [...request.headers].filter(([name]) => name.startsWith("bricole-")),
    ),
    env: {
      keys: Object.keys(env).toSorted(),
      db: db === undefined ? null : Object.keys(db).toSorted(),
      dbKv: typeof db?.kv,
      dbDeleteAll: typeof db?.deleteAll,
      dbSetAlarm: typeof db?.setAlarm,
      dbGetAlarm: typeof db?.getAlarm,
      live: env.LIVE === undefined ? null : Object.keys(env.LIVE).toSorted(),
    },
    outbound,
  };
}

async function writeNote(args, env) {
  const text = typeof args?.text === "string" ? args.text : "a fictional note";
  const item = env.DB.sql
    .exec("INSERT INTO items (text) VALUES (?) RETURNING id", `item for ${text}`)
    .one();
  const note = env.DB.sql
    .exec("INSERT INTO notes (item_id, text) VALUES (?, ?) RETURNING id", item.id, text)
    .one();
  // A fictional credential-shaped string, so the log store's redaction shows.
  console.log(
    `wrote note ${note.id} on item ${item.id}; pat_FictionalTokenForTheRedactionCheck0000`,
  );
  await env.LIVE?.publish("notes", { changed: note.id });
  return { item: item.id, note: note.id };
}

const result = (id, value) => Response.json({ jsonrpc: "2.0", id, result: value });
const failure = (id, code, message) =>
  Response.json({ jsonrpc: "2.0", id, error: { code, message } });

async function mcp(request, env) {
  const message = await request.json();
  const { id, method, params } = message;
  if (id === undefined) return new Response(null, { status: 202 });
  switch (method) {
    case "initialize":
      return result(id, {
        protocolVersion: params?.protocolVersion ?? "2026-07-28",
        capabilities: { tools: {} },
        serverInfo: { name: "probe-app", version: "1" },
      });
    case "tools/list":
      return result(id, { tools });
    case "tools/call": {
      if (params?.name === "report_request") {
        const value = await report(request, env);
        return result(id, {
          content: [{ type: "text", text: JSON.stringify(value) }],
          structuredContent: value,
        });
      }
      if (params?.name === "write_note") {
        if (typeof params.arguments?.text !== "string")
          return result(id, {
            isError: true,
            content: [{ type: "text", text: "write_note needs text." }],
          });
        const value = await writeNote(params.arguments, env);
        return result(id, {
          content: [{ type: "text", text: JSON.stringify(value) }],
          structuredContent: value,
        });
      }
      if (params?.name === "fail_loudly") throw new Error("a fictional failure, for the log check");
      if (params?.name === "wait_a_moment") {
        await new Promise((resolve) => setTimeout(resolve, 3000));
        return result(id, { content: [{ type: "text", text: "waited three seconds" }] });
      }
      return failure(id, -32602, `Unknown tool: ${params?.name}`);
    }
    default:
      return failure(id, -32601, `Method not found: ${method}`);
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/mcp" && request.method === "POST") return mcp(request, env);
    if (url.pathname === "/report") return Response.json(await report(request, env));
    if (url.pathname === "/cookies") {
      const headers = new Headers({ "content-type": "text/plain" });
      headers.append("set-cookie", "app_ok=1; Path=/; HttpOnly");
      headers.append("set-cookie", "__Host-app_ok=1; Path=/; Secure; HttpOnly");
      headers.append("set-cookie", "bricole_x=1; Path=/");
      headers.append("set-cookie", "app_wide=1; Path=/; Domain=localhost");
      return new Response("four cookies set\n", { headers });
    }
    if (url.pathname === "/fail") throw new Error("a fictional failure, for the log check");
    return Response.json({ probe: "ok", path: url.pathname });
  },
};
