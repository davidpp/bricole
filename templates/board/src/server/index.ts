// The team board's server module: its page's routes, its MCP tools, and a live notice
// after every write. The host forwards each caller as bricole-* headers, which @bricole/sdk/server
// reads; the board decides every write itself from that viewer.
import { bricole, type Json } from "@bricole/sdk/server";
import {
  type Caller,
  type Database,
  isStatus,
  type Item,
  keyFromSegment,
  listItems,
  moveItem,
  type Outcome,
  type Page,
  pageFor,
  parseCursor,
  parseUpsert,
  type Status,
  statuses,
  type VisitorItem,
  type VisitorPage,
  unknownField,
  upsertItems,
} from "../items";
import { type AppDatabase, database } from "./db";
import { answerMcp, type ToolResult } from "./mcp";

export type Env = {
  /** The artifact's database, narrowed by the platform to `sql` and `transactionSync`. */
  readonly DB: AppDatabase;
  readonly LIVE?: unknown;
};

/** The channel every open page subscribes to; an event names the items that changed. */
const channel = "items";

const status = { "invalid-request": 400, forbidden: 403, "not-found": 404 } as const;

function answer<T>(outcome: Outcome<T>, body: (value: T) => Json): Response {
  return outcome.ok
    ? Response.json(body(outcome.value))
    : Response.json(
        { error: outcome.error, message: outcome.message },
        { status: status[outcome.error] },
      );
}

const itemJson = (item: Item | VisitorItem): Json => ({ ...item });

type Context = { caller: Caller; db: Database; notify: (keys: string[]) => Promise<void> };

/** The caller of this request, or null when the platform itself calls with no one behind it. */
function context(request: Request, env: Env): Context | null {
  const { viewer, live } = bricole(request, env);
  if (viewer === null) return null;
  return {
    caller: viewer,
    db: database(env.DB),
    notify: async (keys) => {
      try {
        await live?.publish(channel, { changed: keys });
      } catch {
        // The write stands; open pages catch up on their next load. Log no item, only the fact.
        console.error("board: a live notice could not be published");
      }
    },
  };
}

const noCaller = () =>
  Response.json(
    { error: "unavailable", message: "This route answers a person or an agent, not the platform." },
    { status: 503 },
  );

async function readBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    return undefined;
  }
}

async function upsert(ctx: Context, args: unknown): Promise<Outcome<string[]>> {
  const parsed = parseUpsert(args);
  if (!parsed.ok) return parsed;
  const saved = upsertItems(ctx.db, ctx.caller, parsed.value, new Date());
  if (saved.ok) await ctx.notify(saved.value);
  return saved;
}

const badStatus = `status is one of ${statuses.join(", ")}.`;

/**
 * One page of items, with one status or all of them, after the page `cursor` ended, for a caller
 * holding data.read: the page's GET /api/items and read_items are held to the same rule.
 */
function read(ctx: Context, wanted: unknown, cursor: unknown): Outcome<Page | VisitorPage> {
  if (!ctx.caller.can("data.read"))
    return {
      ok: false,
      error: "forbidden",
      message: "Your access does not include reading the board.",
    };
  let only: Status | null = null;
  if (wanted !== undefined && wanted !== null) {
    if (!isStatus(wanted)) return { ok: false, error: "invalid-request", message: badStatus };
    only = wanted;
  }
  let after: [string, string] | null = null;
  if (cursor !== undefined && cursor !== null) {
    after = typeof cursor === "string" ? parseCursor(cursor) : null;
    if (after === null)
      return {
        ok: false,
        error: "invalid-request",
        message: "cursor is the nextCursor an earlier read answered, unchanged.",
      };
  }
  return { ok: true, value: pageFor(ctx.caller, listItems(ctx.db, only, after)) };
}

const pageJson = (page: Page | VisitorPage): { [key: string]: Json } => ({
  items: page.items.map(itemJson),
  ...(page.nextCursor === undefined ? {} : { nextCursor: page.nextCursor }),
});

async function callTool(
  ctx: Context,
  name: string,
  args: Record<string, unknown>,
): Promise<ToolResult> {
  const extra = name === "read_items" ? unknownField(args, ["status", "cursor"]) : undefined;
  if (extra !== undefined)
    return {
      ok: false,
      message: `read_items takes status and cursor only; ${extra} is not a field.`,
    };
  const outcome: Outcome<Record<string, unknown>> =
    name === "read_items"
      ? mapOutcome(read(ctx, args["status"], args["cursor"]), pageJson)
      : mapOutcome(await upsert(ctx, args), (saved) => ({ saved }));
  return outcome.ok ? outcome : { ok: false, message: outcome.message };
}

function mapOutcome<T, U>(outcome: Outcome<T>, map: (value: T) => U): Outcome<U> {
  return outcome.ok ? { ok: true, value: map(outcome.value) } : outcome;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname, searchParams } = new URL(request.url);

    if (pathname === "/mcp" && request.method === "POST")
      return answerMcp(request, async (name, args) => {
        const ctx = context(request, env);
        return ctx === null
          ? { ok: false, message: "A tool call needs a caller." }
          : callTool(ctx, name, args);
      });

    if (pathname === "/api/items") {
      const ctx = context(request, env);
      if (ctx === null) return noCaller();
      if (request.method === "GET")
        return answer(
          read(
            ctx,
            searchParams.get("status") ?? undefined,
            searchParams.get("cursor") ?? undefined,
          ),
          pageJson,
        );
      if (request.method === "POST")
        return answer(await upsert(ctx, await readBody(request)), (saved) => ({ saved }));
    }

    const move = /^\/api\/items\/([^/]+)\/status$/.exec(pathname);
    if (move !== null && request.method === "POST") {
      const ctx = context(request, env);
      if (ctx === null) return noCaller();
      const body = await readBody(request);
      const to =
        typeof body === "object" && body !== null && "status" in body ? body.status : undefined;
      if (!isStatus(to))
        return answer({ ok: false, error: "invalid-request", message: badStatus }, () => null);
      const key = keyFromSegment(move[1] ?? "");
      if (key === null)
        return answer(
          { ok: false, error: "not-found", message: "No item has that key. Reload the board." },
          () => null,
        );
      const moved = moveItem(ctx.db, ctx.caller, key, to, new Date());
      if (moved.ok) await ctx.notify([moved.value.key]);
      return answer(moved, itemJson);
    }

    return Response.json(
      { error: "not-found", message: "The board has no such route." },
      { status: 404 },
    );
  },
};
