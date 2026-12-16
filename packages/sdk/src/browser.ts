// @bricole/sdk/browser: inside an artifact's pages, on its own origin.
// connect() reads /__bricole/context with the cookie the host set at entry, a member's on the
// artifact's origin or a share-link visitor's on its visitor origin, and binds the
// shell's channel. It holds no credential: every call goes to this origin, where the host decides.
import { shellComments } from "./annotator";
import { type Context, contextOf, isMember } from "./context";
import { BricoleError } from "./errors";
import { openLive, type Reconciled } from "./live";
import type { Presence, PresenceHandlers } from "./presence";
import { loadedRevision } from "./loaded";
import { linkTo } from "./link";
import { errorsUrl, pageErrors, pagePath } from "./page-errors";
import { read } from "./read";
import { callTool, listArtifacts } from "./relay";
import type {
  ArtifactId,
  ArtifactInfo,
  CommentTarget,
  Json,
  ListedArtifact,
  ListOptions,
  Member,
  Revision,
  ToolResult,
  Viewer,
} from "./types";
import { viewerOf } from "./viewer";

export { BricoleError, type ErrorCode } from "./errors";
export type * from "./types";
export type { Peer, Presence, PresenceHandlers } from "./presence";

export interface BrowserBricole {
  /** A snapshot for drawing the UI; the host and the app's server decide every call. */
  readonly viewer: Viewer;
  readonly artifact: ArtifactInfo;
  /** Who has access, for a viewer holding `people.list`. A share link's visitor gets none. */
  readonly people: { list(): Promise<Member[]> };
  /**
   * Another artifact's tools, called as the viewer through the shell. Only a read tool
   * its artifact opted in with `_meta["bricole/pages"]: true` answers; any other rejects with
   * `forbidden`, and an artifact the viewer cannot open with `not-found`. Outside a shell every
   * call rejects with `disconnected`.
   */
  readonly tools: {
    call(
      artifact: ArtifactId | (string & {}),
      name: string,
      args?: Readonly<Record<string, unknown>>,
    ): Promise<ToolResult>;
  };
  /**
   * The artifacts the viewer can open, owned and shared, other than this one, once the viewer or
   * an admin allowed this page to list them in the bar above it. The page asks by
   * declaring `listing` in its manifest; until someone allows it, `list()` rejects with `forbidden`.
   * It then lists only what was allowed, and `property` narrows that further: `"key"`, `"!key"` or
   * `"key=value"`, at most 20, as the library's filters take them. Never a way to list more.
   */
  readonly artifacts: { list(options?: ListOptions): Promise<ListedArtifact[]> };
  /**
   * Where a reference to another artifact, `bricole://art_…`, opens: that artifact's
   * page on the host, an absolute URL for an `<a href>`, framed or not. A reference to a thing in
   * it, `bricole://art_…/<key>`, opens the artifact for now. Undefined for anything that is not a
   * reference. Following the link grants nothing: the host asks the viewer to sign in or answers
   * not-found as it does for any link.
   */
  linkTo(ref: string): string | undefined;
  /**
   * Present only when the revision declares `live` and the viewer is not a share link's visitor.
   * Without it, no event stream is opened.
   */
  readonly live?: {
    subscribe(channel: string, onEvent: (event: Json) => void): () => void;
    /**
     * After the stream comes back from a drop and the revision is reconciled: events may have been
     * missed, so read again the state the page watches. Returns a function that removes it.
     */
    onReconnect(handler: () => void): () => void;
    /**
     * Shares a small JSON state of this page's with everyone else who has the artifact open, and
     * hears theirs, each named by the host: `actor`, `label` (their display name) and `connection`
     * (one per page, so one person's two tabs are two peers). Nothing is stored or replayed.
     *
     * `set(state)` replaces this page's state; calls are coalesced to the latest and sent within
     * the host's rate limit, and the state is sent again after a reconnect and whenever someone
     * new appears, so a newcomer that sets a state sees everyone who has set one. To be
     * discovered, a page must set a state: one that never does is not seen, and hears the others
     * only as they next change theirs, so a page that lists who is here announces itself first,
     * even with a state as small as `{}`. A state larger than the host's byte cap throws
     * `invalid-request`.
     *
     * `onPeer` fires when a peer appears or sends a new state, and on start for each peer already
     * heard on the open stream; `onLeave` when their page closes its stream, 90 seconds after the
     * last message from a peer seen re-sending its state, and for every peer when this page's stream
     * drops (the list fills again as they re-send). A page with a state re-sends it every 15
     * seconds; a peer that has never re-sent, such as a page on an older SDK, stays until its page
     * closes. `peers()` lists them now. One presence per page: `stop()` ends it, no handler runs
     * after it, and others see this page's last state until its stream closes, or until 90
     * seconds after its last message once they have seen it re-send. A presence started again
     * while the stream stayed open starts with the peers already heard on it.
     */
    presence(handlers?: PresenceHandlers): Presence;
  };
  /**
   * Only a viewer holding `comments.write` is offered comment controls: for anyone else
   * `annotate()`, `enableElementPicking()` and `propose()` draw and send nothing.
   */
  readonly comments: {
    /**
     * Selection-to-comment on this document; returns a stop function. Records the document's
     * selection exactly, trimmed of whitespace at its edges only. Takes no selection policy: an
     * app that wants one changes the selection itself, or builds targets with propose().
     */
    annotate(): () => void;
    /** Enable desktop element selection in supporting shells. */
    enableElementPicking(): void;
    /** Opens the shell's composer on a target, from the app's own button. */
    propose(target: CommentTarget): void;
    /**
     * Called when the reader reveals a comment the page cannot show: its target is missing, or found
     * in a hidden view. The handler shows the view that holds it (a route, a tab, a mode), and the
     * page looks again once its promise settles, or after four seconds. With a handler, the panel
     * keeps a thread it cannot find revealable and marks it no longer on the page only once the
     * handler could not show it; without one, it marks it at once.
     */
    onReveal(handler: (target: CommentTarget) => void | Promise<void>): void;
  };
}

let connected: Promise<BrowserBricole> | undefined;

// The page's uncaught errors, kept from the moment this module loads (page-errors.ts). On a Bricole
// host the document's own revision stamp is readable already, so they are sent from now on, and a
// page that throws before it calls connect() is still reported; without a stamp, connect() starts
// them once the context names the revision.
const reported =
  typeof window === "undefined"
    ? undefined
    : pageErrors(
        (body) =>
          fetch(errorsUrl(location.origin), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body,
            credentials: "same-origin",
            keepalive: true,
          }),
        () => pagePath(location.pathname),
      );
if (reported !== undefined) {
  window.addEventListener("error", reported.error);
  window.addEventListener("unhandledrejection", reported.rejection);
  const loaded = loadedNow();
  if (loaded !== undefined) reported.start(loaded);
}

/** The revision the host stamped on this document (loaded.ts). */
function loadedNow(): number | undefined {
  return loadedRevision(
    performance.getEntriesByType("navigation") as PerformanceNavigationTiming[],
  );
}

/**
 * Connects to the host serving this page, once per page: later calls answer the same connection.
 * Outside a shell, as when the app's origin is opened at the top level, comment calls do nothing.
 * The page's uncaught errors and unhandled rejections go to the artifact's log, where read_logs
 * shows them, at most 10 per page load: from the moment this module loads on a Bricole host, and
 * from connect() in a browser that lists no revision stamp.
 */
export function connect(): Promise<BrowserBricole> {
  connected ??= start().catch((error: unknown) => {
    connected = undefined;
    throw error;
  });
  return connected;
}

async function start(): Promise<BrowserBricole> {
  const context = await readContext();
  // The revision this document is, from the host's stamp on its own response, not the head the
  // context answered, which may be later already: the shell attaches comments to it, the stream
  // announces revisions after it, and the page's errors are reported against it. The fallback, for
  // a browser that lists no stamp, is that head: right unless a publish landed between this page's
  // load and this read.
  const loaded = loadedNow();
  const { shellOrigin, bindings } = context;
  const revision = (loaded ?? context.artifact.revision) as Revision;
  reported?.start(revision);
  const artifact: ArtifactInfo = { ...context.artifact, revision };
  const url = new URL("/__bricole/events", location.href);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  // A share link's visitor reads no event stream, nor the people list.
  const anonymous = context.viewer.kind === "anonymous";
  const live =
    bindings.includes("live") && !anonymous
      ? openLive({
          url: url.href,
          revision: artifact.revision,
          // The base the context names is this page's only when the context names its revision.
          ...(context.base === undefined || context.artifact.revision !== artifact.revision
            ? {}
            : { base: context.base }),
          reconcile: async (): Promise<Reconciled> => {
            const now = await readContext();
            // The browser may have become a visitor's since, who reads no stream.
            return now.bindings.includes("live") && now.viewer.kind !== "anonymous"
              ? {
                  live: true,
                  revision: now.artifact.revision,
                  ...(now.base === undefined ? {} : { base: now.base }),
                }
              : { live: false };
          },
        })
      : undefined;
  const viewer = viewerOf(context.viewer);
  return {
    viewer,
    artifact,
    people: { list: anonymous ? async () => [] : listPeople },
    tools: { call: callTool },
    artifacts: { list: listArtifacts },
    linkTo: (ref) => linkTo(shellOrigin, ref),
    ...(live === undefined ? {} : { live }),
    comments: shellComments(shellOrigin, artifact.id, artifact.revision, {
      proposes: viewer.can("comments.write"),
    }),
  };
}

async function readContext(): Promise<Context> {
  const body = await read("/__bricole/context");
  const context = contextOf(body);
  if (context === undefined)
    throw new BricoleError(
      "disconnected",
      "The host's context for this page couldn't be read. Reload the page; if it persists, the host and this SDK disagree on its shape.",
    );
  return context;
}

async function listPeople(): Promise<Member[]> {
  const body = await read("/__bricole/people");
  const people =
    typeof body === "object" && body !== null && "people" in body ? body.people : undefined;
  if (!Array.isArray(people) || !people.every(isMember))
    throw new BricoleError("unavailable", "The list of people couldn't be read. Try again.");
  return people;
}
