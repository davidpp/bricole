// The server module: one ES module, a plain fetch router for the page's routes. The
// host forwards each caller as bricole-* headers, which @bricole/sdk/server reads; the document
// decides every read and write itself (src/store.ts, src/history.ts).
//
//   GET  api/doc                  the whole document now
//   GET  api/doc?at=R[&tab=T]     the document, or one tab, as it stood at rev R
//   GET  api/doc?since=R          what changed after rev R, block by block
//   POST api/doc                  {changes}: tabs, settings, a tab's whole content
//   GET  api/steps?since=R        every step after rev R, with the tabs and settings now
//   POST api/steps                {tab, version, steps, client, since}: steps made on a tab
//   GET  api/history?tab=T        a tab's writes, newest first (&before=R for older ones)
//   POST api/restore              {tab, rev}: the tab as it was at rev, as new steps
//   GET  api/suggestions          the open suggestions: {id, tab, author, at, state}
//   POST api/suggestions          {id, decision: accept | reject | withdraw, version}
//   GET  api/requests             what the caller asked their agent from the page
//   POST api/requests             {kind, text, preset?, tab, block, quote?, start?, end?, context}
//   POST api/files?name=N         the body's bytes as a new file, named N, typed by Content-Type; answers {file, name, type, size, width, height}
//   GET  api/files/F              a file's bytes: a picture inline, anything else as a download
//   GET  api/files/F?meta         a file's description, with the origin its uploader claimed
//   GET  api/export?format=X     the document as a download: docx (every tab), markdown, html or
//                                 text (one tab: &tab=T, else the first); &title= names the file
//   POST mcp                      the agent tools (src/server/tools.ts), forwarded by the platform
//
// A live event follows every accepted write on the `doc` channel: the steps when they fit, or
// `{rev}` alone, after which open pages read the steps since their last rev. A request from the page
// and its answer are announced on `requests` as `{request, state}`, without its words.
import { bricole, type Json } from "@bricole/sdk/server";
import { deltaSince, historyOf, readAt, restoreTab } from "../history";
import {
  acceptSteps,
  applyChanges,
  channel,
  type LiveEvent,
  liveEvent,
  type Outcome,
  parseSteps,
  parseWrite,
  readDoc,
  stepsSince,
} from "../store";
import {
  addRequest,
  closeRequest,
  createDoc,
  decideTool,
  editDoc,
  listRequests,
  readDocTool,
  type ToolOutcome,
} from "../agent/store";
import { decideSuggestion } from "../decide";
import { listSuggestions } from "../suggestions";
import { fileMeta, fileResponse, readFile, receiveUpload, storeFile } from "../files";
import { exportDoc, exportFormats, type ExportFormat } from "../exporting";
import { uploadFile } from "../agent/files";
import { exportTool } from "../agent/exporting";
import { type AppDatabase, database } from "./db";
import { answerMcp, type ToolResult } from "./mcp";

/** The live channel a request and its answer are announced on: ids and states, never words. */
const requestChannel = "requests";

export type Env = {
  /** The artifact's database, narrowed by the platform to `sql` and `transactionSync`. */
  readonly DB: AppDatabase;
  readonly LIVE?: unknown;
};

const status = {
  "invalid-request": 400,
  forbidden: 403,
  conflict: 409,
  "too-large": 413,
  unavailable: 503,
} as const;

/**
 * A mention names a person by act_ ID, which a share link's visitor never receives: every answer
 * to one goes through this, which keeps the name and drops the ID wherever a mention appears.
 */
export function forVisitor(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(forVisitor);
  if (typeof value !== "object" || value === null) return value;
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) out[key] = forVisitor(child);
  if (out["type"] === "mention" && typeof out["attrs"] === "object" && out["attrs"] !== null)
    out["attrs"] = { ...(out["attrs"] as object), person: null };
  return out;
}

function answer<T>(outcome: Outcome<T>, body: (value: T) => unknown, extra?: Json): Response {
  if (outcome.ok) return Response.json(body(outcome.value));
  return Response.json(
    { error: outcome.error, message: outcome.message, ...(extra as object) },
    { status: status[outcome.error] },
  );
}

const refuse = (message: string) =>
  Response.json({ error: "invalid-request", message }, { status: 400 });

async function readBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    return undefined;
  }
}

/** A whole number from 0 in the query, or undefined when absent; NaN when malformed. */
function count(url: URL, name: string): number | undefined {
  const text = url.searchParams.get(name);
  if (text === null) return undefined;
  return /^\d{1,15}$/.test(text) ? Number(text) : Number.NaN;
}

/** Whether a share link's visitor asks. tools/list comes with no caller at all (the build calls it). */
function fromVisitor(request: Request, env: Env): boolean {
  try {
    return bricole(request, env).viewer?.kind === "anonymous";
  } catch {
    return false;
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const response = await serve(request, env);
    if (
      !response.headers.get("content-type")?.startsWith("application/json") ||
      !fromVisitor(request, env)
    )
      return response;
    return Response.json(forVisitor(await response.json()), {
      status: response.status,
      headers: response.headers,
    });
  },
};

async function serve(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const route = `${request.method} ${url.pathname}`;
  // tools/list answers before any caller is read: the build and the platform's probe call it
  // with no host headers and no bindings.
  if (route === "POST /mcp")
    return answerMcp(request, async (name, args) => callTool(request, env, name, args));
  const { viewer, live } = bricole(request, env);
  if (viewer === null)
    return Response.json(
      {
        error: "unavailable",
        message: "This route answers a person or an agent, not the platform.",
      },
      { status: 503 },
    );
  const db = database(env.DB);
  const now = new Date();
  const publish = async (event: LiveEvent) => {
    try {
      await live?.publish(channel, event as unknown as Json);
    } catch {
      // The write stands; open pages catch up on their next read. Log only the fact.
      console.error("a live notice could not be published");
    }
  };

  switch (route) {
    case "GET /api/doc": {
      const at = count(url, "at");
      const since = count(url, "since");
      if (Number.isNaN(at) || Number.isNaN(since)) return refuse("at and since are revs.");
      if (at !== undefined)
        return answer(readAt(db, viewer, at, url.searchParams.get("tab") ?? undefined), (v) => v);
      if (since !== undefined) return answer(deltaSince(db, viewer, since), (v) => v);
      return answer(readDoc(db, viewer), (v) => v);
    }
    case "POST /api/doc": {
      const parsed = parseWrite(await readBody(request));
      if (!parsed.ok) return answer(parsed, () => null);
      const saved = applyChanges(db, viewer, parsed.value, now);
      if (saved.ok && !saved.value.replayed) await publish(liveEvent(saved.value.rev));
      return answer(saved, (v) => v);
    }
    case "GET /api/steps": {
      const since = count(url, "since");
      if (since === undefined || Number.isNaN(since)) return refuse("since is a rev.");
      return answer(stepsSince(db, viewer, since), (v) => v);
    }
    case "POST /api/steps": {
      const parsed = parseSteps(await readBody(request));
      if (!parsed.ok) return answer(parsed, () => null);
      const { since, ...post } = parsed.value;
      const saved = acceptSteps(db, viewer, post, now);
      if (saved.ok) await publish(liveEvent(saved.value.rev, post));
      if (saved.ok && saved.value.suggested) await announceSuggestions(live);
      if (!saved.ok && saved.error !== "conflict") return answer(saved, () => null);
      // Accepted or behind: either way the sender needs what happened since its rev.
      const catchUp = stepsSince(db, viewer, since);
      if (!catchUp.ok) return answer(catchUp, () => null);
      return answer(saved, (v) => ({ ...v, catchUp: catchUp.value }), {
        catchUp: catchUp.value as unknown as Json,
      });
    }
    case "GET /api/history": {
      const tab = url.searchParams.get("tab");
      const before = count(url, "before");
      if (tab === null || Number.isNaN(before)) return refuse("Name the tab; before is a rev.");
      return answer(historyOf(db, viewer, tab, before), (v) => v);
    }
    case "GET /api/requests": {
      const listed = listRequests(db, viewer, { state: "all" });
      return listed.ok
        ? Response.json(listed.value)
        : Response.json({ error: "forbidden", message: listed.refusal.message }, { status: 403 });
    }
    case "POST /api/requests": {
      const added = addRequest(db, viewer, await readBody(request), now);
      if (!added.ok) {
        const forbidden = added.refusal.code === "forbidden";
        return Response.json(
          {
            error: forbidden ? "forbidden" : "invalid-request",
            message: added.refusal.message,
          },
          { status: forbidden ? 403 : 400 },
        );
      }
      await announce(live, added);
      return Response.json(added.value);
    }
    case "GET /api/suggestions":
      return answer(listSuggestions(db, viewer), (v) => v);
    case "POST /api/suggestions": {
      const body = (await readBody(request)) as
        | { id?: unknown; decision?: unknown; version?: unknown }
        | undefined;
      const decided = decideSuggestion(db, viewer, body?.id, body?.decision, body?.version, now);
      if (decided.ok) {
        await publish(liveEvent(decided.value.rev, decided.value.post));
        await announceSuggestions(live);
        return answer(decided, (v) => ({ rev: v.rev, tabs: v.tabs }));
      }
      // A suggestion changed since it was read: the answer carries it as it is now.
      return answer(
        decided,
        () => null,
        decided.current === undefined ? undefined : ({ current: decided.current } as Json),
      );
    }
    case "POST /api/restore": {
      const body = (await readBody(request)) as { tab?: unknown; rev?: unknown } | undefined;
      const { tab, rev } = body ?? {};
      if (typeof tab !== "string" || typeof rev !== "number" || !Number.isInteger(rev))
        return refuse("Send {tab, rev}.");
      const restored = restoreTab(db, viewer, tab, rev, now);
      if (restored.ok && restored.value.post !== undefined)
        await publish(liveEvent(restored.value.rev, restored.value.post));
      if (restored.ok && restored.value.reopened) await announceSuggestions(live);
      return answer(restored, (v) => ({ rev: v.rev }));
    }
  }
  const fileId = /^\/api\/files\/([A-Za-z0-9_-]{1,40})$/.exec(url.pathname)?.[1];
  if (request.method === "GET" && fileId !== undefined) {
    if (url.searchParams.has("meta")) return answer(fileMeta(db, viewer, fileId), (v) => v);
    const read = readFile(db, viewer, fileId);
    return read.ok ? fileResponse(read.value.meta, read.value.bytes) : answer(read, () => null);
  }
  if (route === "GET /api/export") {
    const format = url.searchParams.get("format") ?? "docx";
    if (!(exportFormats as readonly string[]).includes(format))
      return refuse(`format is ${exportFormats.join(", ")}.`);
    const tab = url.searchParams.get("tab");
    const title = url.searchParams.get("title");
    const exported = exportDoc(db, viewer, format as ExportFormat, {
      ...(tab === null ? {} : { tab }),
      ...(title === null ? {} : { title }),
    });
    if (!exported.ok) return answer(exported, () => null);
    const { name, type, bytes } = exported.value;
    const ascii = name.replace(/[^\x20-\x7e]|["\\]/g, "_");
    return new Response(bytes as Uint8Array<ArrayBuffer>, {
      headers: {
        "Content-Type": type,
        "Content-Disposition": `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`,
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "no-store",
      },
    });
  }
  if (route === "POST /api/files") {
    // The name rides in the URL: the host forwards only an allowlist of headers.
    const name = url.searchParams.get("name") ?? "";
    // The grant first and the size while reading: a refused upload is never buffered.
    const received = await receiveUpload(viewer, request);
    if (!received.ok) return answer(received, () => null);
    const bytes = received.value;
    const type = request.headers.get("content-type")?.split(";")[0]?.trim();
    return answer(storeFile(db, viewer, { name, ...(type ? { type } : {}), bytes }, now), (v) => v);
  }
  return Response.json({ error: "not-found", message: "No such route." }, { status: 404 });
}

type Live = ReturnType<typeof bricole>["live"];

/** The live channel a new or decided suggestion is announced on, without its words. */
const suggestionChannel = "suggestions";

async function announceSuggestions(live: Live): Promise<void> {
  try {
    await live?.publish(suggestionChannel, { changed: true });
  } catch {
    console.error("a live notice could not be published");
  }
}

async function announce(live: Live, outcome: ToolOutcome): Promise<void> {
  if (!outcome.ok) return;
  try {
    if (outcome.rev !== undefined)
      await live?.publish(channel, liveEvent(outcome.rev, outcome.post) as unknown as Json);
    if (outcome.request !== undefined)
      await live?.publish(requestChannel, {
        request: outcome.request.id,
        state: outcome.request.state,
      });
  } catch {
    // The write stands; open pages catch up on their next read. Log only the fact.
    console.error("a live notice could not be published");
  }
}

/** One agent tool call, as the caller the platform forwarded. */
async function callTool(
  request: Request,
  env: Env,
  name: string,
  args: Record<string, unknown>,
): Promise<ToolResult> {
  const { viewer, live } = bricole(request, env);
  if (viewer === null)
    return {
      ok: false,
      refusal: {
        code: "unavailable",
        message: "A tool call needs a caller.",
        see: "references/refusals.md#unavailable",
      },
    };
  const db = database(env.DB);
  const now = new Date();
  const outcome =
    name === "read_doc"
      ? readDocTool(db, viewer, args)
      : name === "create_doc"
        ? createDoc(db, viewer, args, now)
        : name === "edit_doc"
          ? editDoc(db, viewer, args, now)
          : name === "list_requests"
            ? listRequests(db, viewer, args)
            : name === "upload_file"
              ? uploadFile(db, viewer, args, now)
              : name === "export_doc"
                ? exportTool(db, viewer, args)
                : name === "decide_suggestion"
                  ? decideTool(db, viewer, args, now)
                  : closeRequest(db, viewer, args, now);
  await announce(live, outcome);
  if (outcome.ok && (name === "decide_suggestion" || outcome.value["suggestion"] !== undefined))
    await announceSuggestions(live);
  return outcome.ok ? { ok: true, value: outcome.value } : { ok: false, refusal: outcome.refusal };
}
