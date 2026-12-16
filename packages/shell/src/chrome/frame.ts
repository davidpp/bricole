import type { CommentId, CommentTarget, Part, ShellMessage } from "@bricole/protocol";
import { AppMessage, ChannelRequest } from "@bricole/protocol/channel";
import { channelVersion } from "@bricole/protocol/constants";
import { maxPropertyFilters, PropertyFilters } from "@bricole/protocol/properties";
import { shareablePath, withViewPath } from "@bricole/protocol/routes";
import type { Failure, RelayApi } from "./api";

// The shell's end of the channel with the app in its frame. On each load
// of the frame the shell makes a new MessageChannel and transfers one port, addressed to the
// artifact's origin, so the host's own entry page never receives it. Every message from the app
// is a claim: each is validated against the protocol schema before the panel sees it. The shell
// also relays the page's read-tool calls on other artifacts, as the viewer.

/** The most relayed calls one frame has in flight; the rest wait their turn. */
export const relayLimit = 8;

const noRelay = "This page relays no calls to other artifacts.";
const unanswered = "The shell could not complete this call. Try again in a moment.";

const badFilters = `property takes at most ${maxPropertyFilters} filters, each key, !key or key=value, as a listing takes them.`;
const badCall = "The shell couldn’t read this call. Check its arguments against the SDK’s types.";

/**
 * A relayed call the schema refused still names its request, so the page hears why at once instead
 * of waiting out the SDK's timeout. Anything that is not a relayed call with a readable request id
 * is dropped, as before.
 */
function refuseMalformed(port: MessagePort, data: unknown): void {
  if (typeof data !== "object" || data === null) return;
  const type = "type" in data ? data.type : undefined;
  const answer =
    type === "artifacts.list"
      ? "artifacts.result"
      : type === "tools.call"
        ? "tools.result"
        : undefined;
  const request = ChannelRequest.safeParse("request" in data ? data.request : undefined);
  if (answer === undefined || !request.success) return;
  const filters = "property" in data ? data.property : undefined;
  const message =
    type === "artifacts.list" && !PropertyFilters.optional().safeParse(filters).success
      ? badFilters
      : badCall;
  port.postMessage(
    { type: answer, request: request.data, ok: false, error: "invalid-request", message },
    [],
  );
}

/** A relayed call's failure as the channel carries it: the host's code and its sentence. */
function refusalOf(failure: Failure): { error: string; message: string } {
  const { code, message } = failure;
  return {
    error: code.slice(0, 64),
    message: (message === "" ? `The host refused this call (${code}).` : message).slice(0, 2000),
  };
}

export type View = {
  readonly path: string;
  readonly picksElements?: boolean;
  /** The app shows a view for a target it cannot find right now, and answers each reveal. */
  readonly reveals?: boolean;
  readonly anchors: readonly { readonly part: Part; readonly label: string }[];
};

export type FrameEvents = {
  /** The app answered hello: the revision it is running. */
  connected(revision: number): void;
  /** The app speaks a channel version this shell does not, so comments stay panel-only. */
  refused(message: string): void;
  view(view: View): void;
  /** A target to open the composer on; only offered while the reader is acting (user activation). */
  propose(target: CommentTarget, point?: { x: number; y: number }): void;
  togglePicker?(enabled: boolean): void;
  disconnected?(): void;
  anchored(results: readonly { readonly id: CommentId; readonly found: boolean }[]): void;
  select(id: CommentId): void;
  /** The app's answer to the reveal sent with `request`. */
  revealed(request: string, shown: boolean): void;
};

export type Frame = {
  picker(mode: "off" | "ready" | "pick" | "locked"): void;
  show(comments: readonly { readonly id: CommentId; readonly target: CommentTarget }[]): void;
  reveal(request: string, id: CommentId, target: CommentTarget): void;
  /**
   * Sends the frame to a path on the artifact's origin, always through the host's entry page,
   * which signs the frame in again when it needs to.
   */
  navigate(path: string): void;
  /** Restore a traversed shell address without adding a frame entry to the forward stack. */
  restore(path: string): void;
};

export function bindFrame(
  frame: HTMLIFrameElement,
  appOrigin: string,
  artifact: string,
  mirrorPath: (path: string) => void,
  events?: FrameEvents,
  relay?: RelayApi,
): Frame {
  let port: MessagePort | undefined;
  let ready = false;

  // Relayed calls, at most relayLimit at once for the frame. Each answers on the port that asked,
  // and a call from a document the frame has since left is dropped, run or not.
  let inFlight = 0;
  const waiting: (() => Promise<void>)[] = [];
  const drain = () => {
    while (inFlight < relayLimit && waiting.length > 0) {
      const job = waiting.shift()!;
      inFlight++;
      void job().finally(() => {
        inFlight--;
        drain();
      });
    }
  };
  /** Runs `work` in its turn; if it throws, the page is answered `failed` instead. */
  const relayed = (asker: MessagePort, work: () => Promise<ShellMessage>, failed: ShellMessage) => {
    waiting.push(async () => {
      if (port !== asker) return;
      const reply = await work().catch(() => failed);
      if (port === asker) asker.postMessage(reply, []);
    });
    drain();
  };
  const send = (message: ShellMessage) => {
    if (ready) port?.postMessage(message);
  };

  // The iframe already owns the browser history entry for its navigation. Only replace the
  // shell address, keeping both Back and Forward under the browser's control. Coalesce noisy
  // view reports so an app cannot exhaust the browser's history-write budget.
  let pending: ReturnType<typeof setTimeout> | undefined;
  let latest: string | undefined;
  let lastWrite = -Infinity;
  let lastView: string | undefined;
  const mirror = (path: string) => {
    if (!shareablePath(path)) return;
    lastView = path;
    latest = path;
    if (pending !== undefined) return;
    const write = () => {
      pending = undefined;
      if (latest === undefined) return;
      lastWrite = performance.now();
      mirrorPath(latest);
    };
    const delay = 500 - (performance.now() - lastWrite);
    if (delay > 0) pending = setTimeout(write, delay);
    else write();
  };

  const offer = () => {
    clearTimeout(pending);
    pending = undefined;
    latest = undefined;
    port?.close();
    ready = false;
    events?.disconnected?.();
    const channel = new MessageChannel();
    port = channel.port1;
    const mine = channel.port1;
    mine.addEventListener("message", (event) => {
      if (port !== mine) return;
      const parsed = AppMessage.safeParse(event.data);
      if (!parsed.success) return void (ready && refuseMalformed(mine, event.data));
      const message = parsed.data;
      if (message.type === "hello") {
        // One hello per port: each new document gets a new port, so a repeat on a ready one
        // would only cost the panel another read and redraw.
        if (ready) return;
        if (message.version !== channelVersion) {
          events?.refused(
            `This app speaks version ${message.version} of the comment channel and this page speaks ${channelVersion}, so comments can’t point into it. Comments on the whole artifact still work here.`,
          );
          mine.close();
          return;
        }
        if (message.artifact !== artifact) return void mine.close();
        ready = true;
        return events?.connected(message.revision);
      }
      if (!ready) return;
      switch (message.type) {
        case "comments.view":
          mirror(message.path);
          return events?.view({
            path: message.path,
            anchors: message.anchors,
            picksElements: message.picksElements === true,
            reveals: message.reveals === true,
          });
        case "comments.propose":
          // An app cannot open the composer by itself: only while the reader is acting.
          if (navigator.userActivation?.isActive === true)
            events?.propose(message.target, message.point);
          return;
        case "comments.togglePicker":
          if (!message.enabled || navigator.userActivation?.isActive === true)
            events?.togglePicker?.(message.enabled);
          return;
        case "comments.anchored":
          return events?.anchored(message.results);
        case "comments.select":
          return events?.select(message.id);
        case "comments.revealed":
          return events?.revealed(message.request, message.shown);
        case "tools.call": {
          const { request, name } = message;
          const target = message.artifact;
          const fail = (error: string, text: string): ShellMessage => ({
            type: "tools.result",
            request,
            ok: false,
            error,
            message: text,
          });
          // The page reaches its own server on its own origin; the relay is for other artifacts.
          if (target === artifact)
            return mine.postMessage(
              fail("invalid-request", "A page calls its own artifact's tools on its own server."),
              [],
            );
          return relayed(
            mine,
            async () => {
              if (relay === undefined) return fail("unavailable", noRelay);
              const answer = await relay.callTool(target, name, message.arguments ?? {});
              if (answer.ok)
                return { type: "tools.result", request, ok: true, result: answer.value };
              const { error, message: text } = refusalOf(answer.error);
              return fail(error, text);
            },
            fail("unavailable", unanswered),
          );
        }
        case "artifacts.list": {
          const { request } = message;
          const fail = (error: string, text: string): ShellMessage => ({
            type: "artifacts.result",
            request,
            ok: false,
            error,
            message: text,
          });
          const { property } = message;
          return relayed(
            mine,
            async () => {
              if (relay === undefined) return fail("unavailable", noRelay);
              // The host decides what this page may list and leaves the page itself out.
              const answer = await relay.listArtifacts(property);
              if (answer.ok)
                return {
                  type: "artifacts.result",
                  request,
                  ok: true,
                  artifacts: [...answer.value],
                };
              const { error, message: text } = refusalOf(answer.error);
              return fail(error, text);
            },
            fail("unavailable", unanswered),
          );
        }
      }
    });
    mine.start();
    // Dropped by the browser unless the frame's document is the artifact's own origin.
    frame.contentWindow?.postMessage({ type: "hello", version: channelVersion }, appOrigin, [
      channel.port2,
    ]);
  };
  // Each load is a new document, which gets a new channel. The first offer covers an app that
  // finished loading before this script ran; the browser drops it if the frame is elsewhere.
  frame.addEventListener("load", offer);
  offer();

  return {
    picker: (mode) => send({ type: "comments.picker", mode }),
    show: (comments) => send({ type: "comments.show", comments: [...comments] }),
    reveal: (request, id, target) => send({ type: "comments.reveal", request, id, target }),
    restore: (path) => {
      const current = lastView ?? new URL(frame.src).searchParams.get("path") ?? "/";
      if (current === path) return;
      clearTimeout(pending);
      pending = undefined;
      latest = undefined;
      lastView = path;
      port?.close();
      port = undefined;
      ready = false;
      // An absolute URL keeps replacement on the host even while the frame is on the app origin.
      const entry = new URL(`/a/${encodeURIComponent(artifact)}/entry`, location.origin);
      frame.contentWindow?.location.replace(withViewPath(entry.href, path));
    },
    navigate: (path) => {
      const entry = `/a/${encodeURIComponent(artifact)}/entry`;
      frame.src = withViewPath(entry, path);
    },
  };
}
