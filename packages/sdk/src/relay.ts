import type { AppMessage, ShellMessage } from "@bricole/protocol";
import { insideFrame, onPortOpened, shellMessage } from "./channel";
import { BricoleError, type ErrorCode } from "./errors";
import type { ArtifactId, ListedArtifact, ListOptions, ToolResult } from "./types";

// The page's calls on other artifacts, which the shell makes as the viewer: a read tool
// whose artifact opted it in for pages, and the viewer's listing. Each goes on the port the
// annotator said hello on and is answered by the request id it carries. A call made before the
// shell offers a port waits for one, and one still unanswered when the port is replaced is sent
// again on the new one: both are reads.

/** How long a call waits for the shell before it gives up. */
const answerWithin = 30_000;

type Pending = {
  readonly message: AppMessage;
  readonly settle: (reply: ShellMessage) => void;
};

const pending = new Map<string, Pending>();
let port: MessagePort | undefined;
let bound = false;

function bind(): void {
  if (bound) return;
  bound = true;
  onPortOpened((next) => {
    port = next;
    next.addEventListener("message", (event) => {
      const reply = shellMessage(event.data);
      if (reply?.type !== "tools.result" && reply?.type !== "artifacts.result") return;
      const asked = pending.get(reply.request);
      if (asked === undefined || answerType[asked.message.type] !== reply.type) return;
      pending.delete(reply.request);
      asked.settle(reply);
    });
    for (const { message } of pending.values()) next.postMessage(message, []);
  });
}

const answerType: Partial<Record<AppMessage["type"], ShellMessage["type"]>> = {
  "tools.call": "tools.result",
  "artifacts.list": "artifacts.result",
};

function ask(build: (request: string) => AppMessage): Promise<ShellMessage> {
  if (!insideFrame)
    return Promise.reject(
      new BricoleError(
        "disconnected",
        "This page isn't inside a Bricole shell, so it cannot call other artifacts.",
      ),
    );
  bind();
  const request = crypto.randomUUID();
  let message: AppMessage;
  try {
    // Checked now, so a call queued for a later port cannot throw when that port opens.
    message = structuredClone(build(request));
  } catch {
    return Promise.reject(
      new BricoleError("invalid-request", "The arguments must be plain JSON values."),
    );
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(request);
      reject(
        new BricoleError(
          "unavailable",
          "The shell didn't answer this call. Reload the page, or try again in a moment.",
        ),
      );
    }, answerWithin);
    pending.set(request, {
      message,
      settle: (reply) => {
        clearTimeout(timer);
        resolve(reply);
      },
    });
    port?.postMessage(message, []);
  });
}

const passed: readonly string[] = [
  "unauthenticated",
  "not-found",
  "forbidden",
  "invalid-request",
  "unavailable",
  "tool-error",
  "app-error",
];

/** The host's or the shell's refusal as an SDK error, with its sentence. */
function refusalOf(error: string, message: string): BricoleError {
  if (passed.includes(error)) return new BricoleError(error as ErrorCode, message);
  if (error === "insufficient_scope") return new BricoleError("forbidden", message);
  // A stale CSRF token means the shell's page is older than the session: reloading fixes both.
  if (error === "csrf") return new BricoleError("unauthenticated", message);
  return new BricoleError("unavailable", message);
}

/**
 * Calls `name` on another artifact as the viewer. Only a read tool its artifact opted in with
 * `_meta["bricole/pages"]: true` answers; any other is `forbidden`. A tool's own error rejects
 * with `tool-error`, its code failing with `app-error`.
 */
export async function callTool(
  artifact: string,
  name: string,
  args: Readonly<Record<string, unknown>> = {},
): Promise<ToolResult> {
  const reply = await ask((request) => ({
    type: "tools.call",
    request,
    artifact: artifact as ArtifactId,
    name,
    arguments: { ...args },
  }));
  if (reply.type !== "tools.result") throw new Error("a tools.call answered by another type");
  if (!reply.ok) throw refusalOf(reply.error, reply.message);
  return reply.result as ToolResult;
}

/**
 * The artifacts the viewer can open, other than this one, within what the viewer or an admin let
 * this page list, narrowed by `property`. Before anyone allowed it the host refuses with
 * `forbidden`, and the shell answers that refusal, or a malformed filter, as soon as it has it.
 */
export async function listArtifacts({ property }: ListOptions = {}): Promise<ListedArtifact[]> {
  if (property !== undefined && !(Array.isArray(property) && property.every(isText)))
    throw new BricoleError("invalid-request", "property is a list of filters, each a string.");
  const filters = property === undefined ? {} : { property: [...property] };
  const reply = await ask((request) => ({ type: "artifacts.list", request, ...filters }));
  if (reply.type !== "artifacts.result")
    throw new Error("an artifacts.list answered by another type");
  if (!reply.ok) throw refusalOf(reply.error, reply.message);
  return reply.artifacts.map(({ id, title, preview }) =>
    preview === undefined ? { id, title } : { id, title, preview },
  );
}

function isText(value: unknown): value is string {
  return typeof value === "string";
}
