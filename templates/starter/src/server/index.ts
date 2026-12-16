// The server module: one ES module, a plain fetch router. It answers the page's JSON
// routes and its own POST /mcp, and after every write it sends a live notice. The host forwards each
// caller as bricole-* headers, which @bricole/sdk/server reads; the app decides every write itself.
import type { Json } from "@bricole/sdk/server";
import {
  channel,
  isTodoKey,
  type Outcome,
  type Page,
  type VisitorPage,
  readPage,
  saveAndNotify,
  tickTodo,
} from "../todos";
import { context, type Env } from "./context";
import { answerMcp } from "./mcp";
import { tools } from "./tools";

const status = { "invalid-request": 400, forbidden: 403, "not-found": 404 } as const;

function answer<T>(outcome: Outcome<T>, body: (value: T) => Json): Response {
  return outcome.ok
    ? Response.json(body(outcome.value))
    : Response.json(
        { error: outcome.error, message: outcome.message },
        { status: status[outcome.error] },
      );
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

const pageJson = (page: Page | VisitorPage): { [key: string]: Json } => ({
  todos: page.todos.map((todo) => ({ ...todo })),
  ...(page.nextCursor === undefined ? {} : { nextCursor: page.nextCursor }),
});

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname, searchParams } = new URL(request.url);

    if (pathname === "/mcp" && request.method === "POST")
      return answerMcp(request, tools, () => context(request, env));

    if (pathname === "/api/todos") {
      const ctx = context(request, env);
      if (ctx === null) return noCaller();
      if (request.method === "GET")
        return answer(
          readPage(ctx.db, ctx.caller, searchParams.get("cursor") ?? undefined),
          pageJson,
        );
      if (request.method === "POST")
        return answer(await saveAndNotify(ctx, await readBody(request)), (saved) => ({ saved }));
    }

    const tick = /^\/api\/todos\/([^/]+)\/tick$/.exec(pathname);
    if (tick !== null && request.method === "POST") {
      const ctx = context(request, env);
      if (ctx === null) return noCaller();
      const body = await readBody(request);
      const done =
        typeof body === "object" && body !== null && "done" in body ? body.done : undefined;
      if (typeof done !== "boolean")
        return answer(
          { ok: false, error: "invalid-request", message: "Send {done: true} or {done: false}." },
          () => null,
        );
      // Keys use only letters, digits and . _ : -, so a key needs no decoding, and anything else
      // names no todo.
      const key = tick[1] ?? "";
      if (!isTodoKey(key))
        return answer(
          { ok: false, error: "not-found", message: "No todo has that key. Reload the list." },
          () => null,
        );
      const ticked = tickTodo(ctx.db, ctx.caller, key, done, new Date());
      if (ticked.ok) await ctx.notify(channel, [ticked.value.key]);
      return answer(ticked, (todo) => ({ ...todo }));
    }

    return Response.json({ error: "not-found", message: "No such route." }, { status: 404 });
  },
};
