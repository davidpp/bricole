// `bun scripts/agent.ts <artifact> <act_…>`: an agent writes a published document through the host's
// /mcp while a scripted page watches it live. The page signs in as the fictional actor through the
// host's local /auth/dev (so: a local host under `bun run dev`, with DEV_SIGNIN on), holds the
// document in the page's own sync engine (src/ui/collab.ts) and takes every `doc` event from the
// artifact's event stream. The agent, with the pat_ token in BRICOLE_TOKEN, calls `inspect_artifact`, then
// `call_artifact_tool` create_doc with a fictional skeleton, and edit_doc to fill its first section. Then the
// page asks its agent to shorten a sentence (POST api/requests), and the agent lists that request
// and answers it in place with edit_doc's answering. The run passes when the page shows the fill,
// applied from the live event's steps without reading the document again, and sees its request
// marked done on the requests channel. BRICOLE_URL picks the host (default http://localhost:8787). It prints no cookie,
// ticket or token.
import { collab } from "prosemirror-collab";
import { EditorState } from "prosemirror-state";
import { toMarkdown } from "../src/doc/markdown";
import { schema } from "../src/doc/schema";
import { api } from "../src/ui/api";
import { Collab } from "../src/ui/collab";

// oxlint-disable-next-line typescript/no-explicit-any -- answers are JSON the script walks freely
type Json = Record<string, any>;

const [artifact, actor] = process.argv.slice(2);
const token = process.env["BRICOLE_TOKEN"];
if (!artifact?.startsWith("art_") || !actor?.startsWith("act_") || !token?.startsWith("pat_")) {
  console.error("Usage: BRICOLE_TOKEN=pat_… bun scripts/agent.ts <art_…> <act_…>");
  process.exit(2);
}
const host = new URL(process.env["BRICOLE_URL"] ?? "http://localhost:8787");

const cookiesOf = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((line) => line.split(";")[0])
    .join("; ");
const unescape = (text: string) =>
  text.replaceAll("&quot;", '"').replaceAll("&#39;", "'").replaceAll("&amp;", "&");

/** A browser's way in: sign in on the host, then hand the entry ticket to the artifact's origin. */
async function enter(): Promise<{ base: string; headers: Record<string, string> }> {
  const signIn = await fetch(new URL(`/auth/dev?actor=${actor}&next=/`, host), {
    redirect: "manual",
  });
  const hostCookie = cookiesOf(signIn);
  if (hostCookie === "") throw new Error(`/auth/dev started no session (${signIn.status}).`);
  const entry = await fetch(new URL(`/a/${artifact}/entry`, host), {
    headers: { Cookie: hostCookie, Accept: "text/html" },
  });
  const html = await entry.text();
  const action = html.match(/<form method="post" action="([^"]+)">/)?.[1];
  const ticket = html.match(/name="ticket" value="([^"]+)"/)?.[1];
  if (action === undefined || ticket === undefined)
    throw new Error(`The entry page answered ${entry.status} without a ticket.`);
  const enterUrl = new URL(unescape(action));
  const entered = await fetch(enterUrl, {
    method: "POST",
    redirect: "manual",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: host.origin },
    body: new URLSearchParams({ ticket: unescape(ticket), path: "/" }),
  });
  const cookie = cookiesOf(entered);
  if (entered.status !== 303 || cookie === "")
    throw new Error(`The artifact origin's enter answered ${entered.status}.`);
  return { base: `${enterUrl.origin}/`, headers: { Cookie: cookie, Origin: enterUrl.origin } };
}

/** One call to the host's authoring MCP, as the token's actor. */
let rpcId = 0;
async function mcp(name: string, args: Record<string, unknown>): Promise<Json> {
  const response = await fetch(new URL("/mcp", host), {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: ++rpcId,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  const text = await response.text();
  const line = text.split("\n").find((each) => each.startsWith("data: "));
  const answer = JSON.parse(line === undefined ? text : line.slice(6));
  const result = answer.result;
  if (result === undefined || result.isError)
    throw new Error(`${name} answered ${JSON.stringify(result ?? answer).slice(0, 400)}`);
  return result.structuredContent;
}

// The page: the document in the sync engine, fed by the artifact's event stream.
const { base, headers } = await enter();
const server = api(base, headers);
let reads = 0;
const transport = {
  ...server.transport,
  since: (rev: number) => {
    reads++;
    return server.transport.since(rev);
  },
};
const page = new Collab(
  {
    client: `script-watch-${crypto.randomUUID().slice(0, 8)}`,
    transport,
    make: (blocks, version) =>
      EditorState.create({
        doc: schema.nodeFromJSON({ type: "doc", content: blocks }),
        plugins: [collab({ version })],
      }),
  },
  await server.transport.read(),
);
const events: { rev: number; steps: boolean }[] = [];
const requestEvents: Json[] = [];
let wake = () => {};
const stream = new WebSocket(new URL(`/a/${artifact}/events`, host.href.replace(/^http/, "ws")), {
  headers: { Authorization: `Bearer ${token}` },
} as unknown as string[]);
await new Promise<void>((resolve, reject) => {
  stream.addEventListener("open", () => resolve());
  stream.addEventListener("error", () => reject(new Error("The event stream did not open.")));
});
stream.addEventListener("message", (message) => {
  const envelope = JSON.parse(String(message.data)) as { channel?: string; event?: Json };
  if (envelope.channel === "requests") {
    requestEvents.push(envelope.event ?? {});
    wake();
    return;
  }
  if (envelope.channel !== "doc") return;
  events.push({ rev: envelope.event?.["rev"], steps: Array.isArray(envelope.event?.["steps"]) });
  page.event(envelope.event);
  wake();
});
const until = async (check: () => boolean, what: string) => {
  const deadline = Date.now() + 10_000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`The page never saw ${what}.`);
    await new Promise<void>((resolve) => {
      wake = resolve;
      setTimeout(resolve, 100);
    });
    await page.catchUp().catch(() => undefined);
  }
};
const tabText = () => {
  const [tab] = page.states.keys();
  const state = tab === undefined ? undefined : page.states.get(tab);
  return state === undefined ? "" : toMarkdown(state.doc);
};

// The agent.
const discovered = await mcp("inspect_artifact", { artifact });
const names = (discovered["tools"]?.["list"] ?? []).map((tool: { name: string }) => tool.name);
/** One of the artifact's own tools through call_artifact_tool, which answers the app's result as it was. */
async function call(name: string, args: Record<string, unknown>): Promise<Json> {
  const result = await mcp("call_artifact_tool", { artifact, name, arguments: args });
  if (result["isError"] === true)
    throw new Error(`${name} was refused: ${JSON.stringify(result["structuredContent"])}`);
  return result["structuredContent"];
}
const created = await call("create_doc", {
  title: "Pantry rota",
  opId: `pantry-${crypto.randomUUID().slice(0, 8)}`,
  markdown:
    "# Pantry rota\n\nWho stocks the community pantry, week by week.\n\n<?block s1?>\n\n<?block s2?>\n",
  blocks: {
    s1: { type: "pending", intent: "Schedule: who stocks which week" },
    s2: { type: "pending", intent: "Rules: what may be stocked" },
  },
});
await until(() => tabText().includes("<!-- pending: Schedule"), "the skeleton");
const readsBeforeFill = reads;
const [first] = created["pending"] as { id: string }[];
const filled = await call("edit_doc", {
  opId: `fill-${crypto.randomUUID().slice(0, 8)}`,
  ops: [
    {
      op: "replace",
      target: { kind: "blocks", ids: [first?.id] },
      with: {
        as: "markdown",
        content: "## Schedule\n\n| Week | Volunteer |\n| --- | --- |\n| 1 | Ada |\n| 2 | Ben |",
      },
    },
  ],
});
await until(() => tabText().includes("## Schedule"), "the fill");
const fillEvent = events.find((event) => event.rev === filled["rev"]);
const readsAfterFill = reads - readsBeforeFill;

// The page asks its own agent to shorten the lead sentence; the agent answers it in place.
const leadLine = "Who stocks the community pantry, week by week.";
const outline = await call("read_doc", {});
const lead = (outline["blocks"] as Json[]).find((block) => block["text"] === leadLine);
const asked = await server.ask({
  kind: "edit",
  text: "Make it shorter",
  preset: "shorter",
  tab: outline["tab"]["id"],
  block: lead?.["id"],
  quote: leadLine,
  start: 0,
  end: leadLine.length,
  context: { mode: "write", tab: outline["tab"]["id"], rev: page.rev, unsaved: false },
});
await until(
  () => requestEvents.some((event) => event["request"] === asked.id),
  "its request announced",
);
const listed = await call("list_requests", {});
const mine = (listed["requests"] as Json[]).find((request) => request["id"] === asked.id);
const answered = await call("edit_doc", {
  opId: `answer-${crypto.randomUUID().slice(0, 8)}`,
  answering: asked.id,
  ops: [
    {
      op: "replace",
      target: {
        kind: "chars",
        block: mine?.["block"],
        start: mine?.["start"],
        end: mine?.["end"],
        text: mine?.["quote"],
      },
      with: { as: "text", content: "Who stocks the pantry each week." },
    },
  ],
});
await until(() => tabText().includes("Who stocks the pantry each week."), "the answer");
await until(
  () => requestEvents.some((event) => event["request"] === asked.id && event["state"] === "done"),
  "its request marked done",
);
const after = await server.requests();
stream.close();
const passed =
  names.includes("edit_doc") &&
  fillEvent?.steps === true &&
  readsAfterFill === 0 &&
  mine !== undefined &&
  after.requests.find((request) => request.id === asked.id)?.state === "done" &&
  page.rev === answered["rev"];
console.log(
  JSON.stringify(
    {
      artifact,
      tools: names,
      skeleton: { rev: created["rev"], pending: created["pending"].length },
      fill: {
        rev: filled["rev"],
        wrote: filled["ops"][0]["wrote"].map((b: { type: string }) => b.type),
      },
      page: {
        rev: page.rev,
        events: events.map((event) => `${event.rev}${event.steps ? " with steps" : ""}`),
        readsAfterFill,
        shows: tabText().split("\n").slice(0, 12),
      },
      request: {
        listedByAgent:
          mine === undefined
            ? null
            : { kind: mine["kind"], preset: mine["preset"], by: "the page's person" },
        events: requestEvents
          .filter((event) => event["request"] === asked.id)
          .map((event) => event["state"]),
        answerRev: answered["rev"],
        stateOnPage: after.requests.find((request) => request.id === asked.id)?.state,
      },
      passed,
    },
    null,
    2,
  ),
);
process.exit(passed ? 0 : 1);
