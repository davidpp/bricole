import type { Comment, CommentId, CommentTarget } from "@bricole/protocol";
import { Resolution } from "@bricole/protocol/comment";
import type { Api, Failure } from "../api";
import { el, focusQuietly, formatTime, shorten } from "../../common/dom";
import type { Frame, View } from "../frame";
import { composerForm, type Choice, type Subject } from "./composer";
import { arrivals, commentFeed } from "./feed";
import { actorKindClass, avatarClass, buttonClass, emptyClass } from "./look";
import { closedNote, resolveFailure, uncertainNote, unavailable } from "./messages";
import {
  offersRevision,
  pinnedPath,
  placementOf,
  revisionWording,
  roleName,
  shownOn,
  targetOfAnchor,
  threadsOf,
  type Pinned,
  type Placement,
  type Thread,
} from "./threads";

// The comment panel: the list, grouped by where each thread sits relative to the
// frame, and the composer. It reads and writes through the public operations with this browser's
// session; the app in the frame only proposes targets and draws highlights.

export type PanelSetup = {
  readonly mount: HTMLElement;
  readonly api: Api;
  readonly actor: string;
  /** The head when the page was served. */
  readonly revision: number;
  /** For an instance, the base revision it served then; absent when its move did not settle. */
  readonly base?: number;
  readonly canWrite: boolean;
  readonly canResolve: boolean;
};

export type Panel = {
  connected(revision: number): void;
  refused(message: string): void;
  view(view: View): void;
  propose(target: CommentTarget, point?: { x: number; y: number }): void;
  togglePicker(enabled: boolean): void;
  disconnected(): void;
  anchored(results: readonly { readonly id: CommentId; readonly found: boolean }[]): void;
  select(id: CommentId): void;
  revealed(request: string, shown: boolean): void;
};

export function startPanel(setup: PanelSetup, frame: () => Frame | undefined): Panel {
  const { mount, api, actor, canWrite, canResolve } = setup;
  let feed = commentFeed();
  const found = new Map<CommentId, boolean>();
  // The one reveal waiting on the app's answer, which a newer one supersedes, and the threads an app
  // that reveals (View.reveals) answered it could not show. Finding a thread again clears it.
  let asked: { readonly request: string; readonly id: CommentId } | undefined;
  let reveals = 0;
  const revealFailed = new Set<CommentId>();
  let view: View | undefined;
  // The revision on screen: what the app said it runs, else the head the page was served at.
  let onScreen = setup.revision;
  // The newest revision this page has heard of; it only moves forward.
  let head = setup.revision;
  // For an instance, the base revision the head serves, which moves while `head` stays put,
  // and the one the document on screen runs: the one the page was served with, or the
  // first heard when the page names none, then for each later document in the frame the first
  // heard after its hello.
  let headBase = setup.base;
  let screenBase = setup.base;
  let screenBaseKnown = true;
  let hellos = 0;
  let loaded = false;
  // Late write receipts cannot restore a thread after a newer read refused access.
  let readRefused = false;
  // The open form holds a send the host may have stored unseen, until a success settles it.
  let unsettled = false;
  // A comment that may be stored left the form unsettled: the total stays unknown for good.
  let lost = false;
  const resolveKeys = new Map<string, string>();
  // The earlier revision the frame shows read-only, when the reader opened one.
  let pinned: Pinned | undefined;
  let returnTo = "/";
  // Threads whose snapshot the reader has opened, kept across redraws.
  const openSnapshots = new Set<CommentId>();
  let resolvedOpen = false;
  // What the app was last asked to look for on this port; only a change is sent again.
  let lastShown = "";

  // Outlives everything it announces, so a result is heard even after its control is gone.
  const announcer = el("div", { class: "visually-hidden", role: "status" });
  document.body.append(announcer);
  const announce = (message: string) => {
    announcer.textContent = "";
    setTimeout(() => (announcer.textContent = message), 50);
  };

  const revised = el("div", { role: "status" });
  const note = el("p", { class: "panel-note" }, "Loading comments…");
  const feedError = el("p", { class: "panel-note panel-alert", role: "status", hidden: true });
  const channelNote = el("p", { class: "panel-note", hidden: true });
  const pinnedNote = el("div", { role: "status" });
  const start = el("button", { type: "button", class: buttonClass("secondary") }, "Comment on…");
  const actions = el("div", { class: "comments-actions" });
  const slot = el("div", { class: "composer-slot" });
  const list = el("div", { class: "threads" });
  mount.replaceChildren(revised, pinnedNote, note, feedError, channelNote, actions, slot, list);

  const aside = mount.closest<HTMLElement>(".comments-panel");
  // Without the Popover API the page shows the panel in flow, and `:popover-open` would throw.
  const panelShows = () =>
    aside !== null && (!("showPopover" in HTMLElement.prototype) || aside.matches(":popover-open"));
  const appFrame = document.querySelector<HTMLIFrameElement>("iframe.app-frame");
  const annotate = el(
    "button",
    {
      type: "button",
      class: buttonClass("secondary"),
      hidden: true,
      "aria-keyshortcuts": "Alt+Shift+A",
      title: "Annotate (Alt+Shift+A)",
    },
    "Annotate",
  );
  const pickHint = el(
    "p",
    { class: "panel-note", hidden: true },
    "Choose an element. Use the arrow keys to move and Enter to select.",
  );
  actions.append(annotate, pickHint);
  let picking = false;

  function setPicking(next: boolean) {
    picking = next;

    aside?.classList.toggle("picking", next);
    aside?.classList.remove("picked-target");
    annotate.textContent = next ? "Done" : "Annotate";
    pickHint.hidden = !next;
    frame()?.picker(next ? "pick" : annotate.hidden ? "off" : "ready");
  }
  function togglePicker() {
    if (annotate.hidden) return;
    if (composer.holdsDraft) {
      aside?.showPopover();
      announce("Post or cancel your comment first.");
      return composer.focus();
    }
    if (composer.isOpen) composer.close();
    start.hidden = false;
    setPicking(!picking);
    aside?.showPopover();
    if (picking) appFrame?.focus();
    else annotate.focus();
  }
  annotate.addEventListener("click", togglePicker);
  document.addEventListener("keydown", (event) => {
    if (
      event.defaultPrevented ||
      event.ctrlKey ||
      event.metaKey ||
      event.isComposing ||
      event.repeat
    )
      return;
    if (
      ((event.code === "KeyA" && event.altKey && event.shiftKey) ||
        (event.key === "Escape" && picking)) &&
      !(
        event.target instanceof Element &&
        event.target.closest("textarea,input,select,[contenteditable]:not([contenteditable=false])")
      ) &&
      !annotate.hidden
    ) {
      event.preventDefault();
      togglePicker();
    }
  });
  aside?.addEventListener("toggle", () => {
    if (!aside.matches(":popover-open") && picking) setPicking(false);
  });
  function resumePicking() {
    if (!picking) return false;
    setPicking(true);
    appFrame?.focus();
    return true;
  }

  const composer = composerForm({
    api,
    revision: () => onScreen,
    describe,
    onPosted: (comment, maybePosted) => {
      unsettled = false;
      if (!readRefused) feed.wrote(comment);
      if (maybePosted)
        mayBeShort(
          "An earlier version of your comment may also have been posted.",
          " Reload the page to check the comments here.",
        );
      render();
      announce(comment.inReplyTo === undefined ? "Comment posted." : "Reply posted.");
      void recheck();
      start.hidden = false;
      if (resumePicking()) return;
      const item = document.getElementById(itemId(comment.id));
      if (item !== null) focusQuietly(item, { scroll: true });
    },
    onUnsure: () => {
      unsettled = true;
      showCount();
    },
    onClosedForGood: (code, maybePosted) => {
      const why = uncertainNote(code);
      if (why !== undefined) mayBeShort(mayHavePosted, why);
      else if (maybePosted) mayBeShort(mayHavePosted, ` ${closedNote(code)}`);
      else note.textContent = closedNote(code);
      annotate.hidden = true;
      setPicking(false);
      start.remove();
      render();
    },
    onCancel: (subject, maybePosted) => {
      if (maybePosted)
        mayBeShort(
          mayHavePosted,
          " Reload the page, then check the comments here before posting it again.",
        );
      unsettled = false;
      showCount();
      start.hidden = false;
      if (resumePicking()) return;
      if (composer.closedForGood) return focusQuietly(note, { scroll: true });
      const back =
        subject?.kind === "reply"
          ? document.querySelector<HTMLElement>(
              `#${itemId(subject.thread.id)} [data-focus="reply"]`,
            )
          : start.isConnected
            ? start
            : null;
      back?.focus();
    },
  });

  const mayHavePosted = "Your comment may have been posted.";
  function mayBeShort(lead: string, how: string): void {
    lost = true;
    showCount();
    note.classList.add("panel-uncertain");
    note.replaceChildren(el("strong", {}, lead), how);
  }

  if (canWrite) {
    actions.append(start);
    start.addEventListener("click", () => {
      start.hidden = true;
      if (!composer.open(slot, { kind: "target", target: {} }, choices())) {
        start.hidden = false;
        composer.focus();
      }
    });
  }

  /** What the panel's own list offers: the whole artifact, this view, and each of its anchors. */
  function choices(): Choice[] {
    const offered: Choice[] = [{ label: "The whole artifact", target: {} }];
    if (view === undefined) return offered;
    offered.push({ label: `This view (${shorten(view.path, 40)})`, target: { path: view.path } });
    for (const anchor of view.anchors)
      offered.push({ label: shorten(anchor.label, 70), target: targetOfAnchor(view, anchor) });
    return offered;
  }

  function describe(subject: Subject): (string | Node)[] {
    if (subject.kind === "reply") {
      const { thread } = subject;
      return [`Replying to ${thread.author.id === actor ? "your comment" : thread.author.label}`];
    }
    return targetLine(subject.target) ?? ["On the whole artifact"];
  }

  // The count on the bar's Comments button, while the total is known.
  const count = document.querySelector<HTMLElement>(".host-bar .comments-count");
  function showCount(): void {
    if (count === null) return;
    count.hidden = !loaded || unsettled || lost;
    count.textContent = String(feed.comments.size);
  }

  // The bar says the page is behind too, since the card that holds the notice may be closed.
  const barRevised = document.querySelector<HTMLElement>(".host-bar .bar-revised");
  /** Takes in a read of the head: its revision, and the base revision it serves. */
  function noticeHead(latest: number, serving: number | undefined): void {
    if (latest > head) head = latest;
    if (latest === head) headBase = serving;
    // An instance's first serve is not a move: it was serving nothing before.
    if (
      (!screenBaseKnown || screenBase === undefined) &&
      latest === onScreen &&
      pinned === undefined
    ) {
      screenBase = serving;
      screenBaseKnown = true;
    }
    showRevised();
  }

  function showRevised(): void {
    const newer = head > onScreen;
    const moved = !newer && pinned === undefined && screenBaseKnown && headBase !== screenBase;
    if (barRevised !== null) {
      barRevised.hidden = !newer && !moved;
      barRevised.replaceChildren(
        el("a", { href: "" }, newer ? `r${head} is current, reload` : "New release, reload"),
      );
    }
    if (!newer && !moved) return revised.replaceChildren();
    revised.replaceChildren(
      el(
        "p",
        { class: "panel-revised" },
        ...(newer
          ? [el("strong", {}, "Revised since you opened it:"), ` revision ${head} is current. `]
          : [el("strong", {}, "Updated since you opened it:"), " the app has a new release. "]),
        el("a", { href: "" }, "Reload to see it"),
        ".",
      ),
    );
  }

  /**
   * Asks the host for the current head. Discovery first moves an instance to the base revision it
   * should serve, so a page back from idle sets off a pending move and hears of it in one recheck.
   */
  async function recheck(): Promise<void> {
    await api.discover();
    const answer = await api.head();
    if (answer.ok) noticeHead(answer.value.revision, answer.value.serving);
  }

  // ---- The list -------------------------------------------------------------------------------

  function render(): void {
    // Redrawing replaces the threads; focus inside one comes back to the same control after.
    const active = document.activeElement;
    const focusThread = active?.closest<HTMLElement>("[data-thread]")?.dataset["thread"];
    const focusKey = active instanceof HTMLElement ? active.dataset["focus"] : undefined;
    const composerFocused = composer.element.contains(active);
    const focusedId = active instanceof HTMLElement && list.contains(active) ? active.id : "";

    const threads = threadsOf(feed.comments.values());
    const open = threads.filter((thread) => thread.first.resolution?.state !== "resolved");
    const resolved = threads.filter((thread) => thread.first.resolution?.state === "resolved");
    const placed = new Map<Placement, Thread[]>();
    for (const thread of open) {
      const where = placementOf(
        thread.first.target,
        view,
        found.get(thread.first.id),
        revealFailed.has(thread.first.id),
      );
      const group = where === "orphaned" ? "here" : where;
      placed.set(group, [...(placed.get(group) ?? []), thread]);
    }
    const groups: Node[] = [];
    const group = (title: string, items: readonly Thread[] | undefined) => {
      if (items === undefined || items.length === 0) return;
      groups.push(
        el(
          "section",
          { class: "thread-group" },
          el("h3", {}, title),
          el("ol", { class: "thread-list" }, ...items.map(renderThread)),
        ),
      );
    };
    group("On this page", placed.get("here"));
    group(
      view === undefined ? "On parts of this artifact" : "Elsewhere in this artifact",
      placed.get("elsewhere"),
    );
    group("On the whole artifact", placed.get("artifact"));
    if (resolved.length > 0) {
      const disclosure = el(
        "details",
        { class: "thread-group resolved-group", open: resolvedOpen },
        el(
          "summary",
          { id: "resolved-threads-summary" },
          "Resolved ",
          el("span", { class: "group-count" }, String(resolved.length)),
        ),
        el("ol", { class: "thread-list" }, ...resolved.map(renderThread)),
      );
      disclosure.addEventListener("toggle", () => {
        if (disclosure.isConnected) resolvedOpen = disclosure.open;
      });
      groups.push(disclosure);
    }
    if (loaded && threads.length === 0)
      groups.push(
        el(
          "div",
          { class: `${emptyClass} panel-empty` },
          el("p", { class: "panel-empty-title" }, "No comments yet."),
          el(
            "p",
            {},
            canWrite
              ? "Threads on this artifact will appear here, with the words each one points at."
              : "Threads on this artifact will appear here when someone starts one.",
          ),
        ),
      );
    list.replaceChildren(...groups);

    // A reply form open under a thread moves into that thread's new slot.
    const subject = composer.subject;
    if (subject?.kind === "reply") {
      const replySlot = document.querySelector(`#${itemId(subject.thread.id)} .reply-slot`);
      if (replySlot !== null) composer.moveTo(replySlot);
      else composer.moveTo(slot);
    }
    // The same control the reader was in, inside the form that was put back.
    if (composerFocused && active instanceof HTMLElement && active.isConnected) active.focus();
    else if (focusThread !== undefined && focusKey !== undefined) {
      // A control can leave its thread, as Show in page does once the page cannot show it: focus
      // stays on the thread rather than dropping to the document.
      const thread = list.querySelector<HTMLElement>(`[data-thread="${focusThread}"]`);
      const control = thread?.querySelector<HTMLElement>(`[data-focus="${focusKey}"]`);
      if (control) control.focus();
      else if (thread instanceof HTMLLIElement) focusQuietly(thread);
    } else if (focusedId) {
      const replacement = document.getElementById(focusedId);
      if (replacement instanceof HTMLLIElement) focusQuietly(replacement);
      else replacement?.focus({ preventScroll: true });
    }
    showCount();
    if (view !== undefined) {
      const shown = shownOn(threads, view);
      const text = JSON.stringify(shown);
      if (text !== lastShown) {
        lastShown = text;
        frame()?.show(shown);
      }
    }
  }

  function renderThread(thread: Thread): HTMLLIElement {
    const { first, replies } = thread;
    const resolution = first.resolution ?? { state: "open", version: 0 };
    const placement = placementOf(
      first.target,
      view,
      found.get(first.id),
      revealFailed.has(first.id),
    );
    const isResolved = resolution.state === "resolved";
    const error = el("p", { class: "thread-error", role: "alert", hidden: true });
    const controls: Node[] = [];
    // A thread the app still finds but could not show keeps its button, so the reader can try again
    // once the view that hides it is gone.
    const reachable =
      placement === "here" ||
      placement === "elsewhere" ||
      (placement === "orphaned" && found.get(first.id) === true);
    if (!isResolved && view !== undefined && reachable)
      controls.push(
        button(placement === "elsewhere" ? "Go to" : "Show in page", "reveal", () => {
          if (first.target === undefined) return;
          const request = String(++reveals);
          asked = { request, id: first.id };
          // Past this, an answer is stale: the reveal is left to try again, and nothing is marked.
          setTimeout(() => {
            if (asked?.request === request) asked = undefined;
          }, 6000);
          frame()?.reveal(request, first.id, first.target);
        }),
      );
    if (first.target?.text === undefined && offersRevision(first, onScreen, pinned))
      controls.push(openRevisionControl(first));
    if (canWrite && !composer.closedForGood)
      controls.push(
        button("Reply", "reply", () => {
          const replySlot = item.querySelector(".reply-slot");
          if (replySlot === null) return;
          if (!composer.open(replySlot, { kind: "reply", thread: first })) composer.focus();
        }),
      );
    if (canResolve)
      controls.push(
        button(isResolved ? "Reopen" : "Resolve", "resolve", () => void resolve(first)),
      );
    const item = el(
      "li",
      {
        class: `thread${placement === "orphaned" ? " thread-orphaned" : ""}`,
        id: itemId(first.id),
        "data-thread": first.id,
      },
      el(
        "article",
        { class: "comment", "aria-labelledby": `${itemId(first.id)}-author` },
        face(first.author),
        meta(first),
        ...(targetLine(first.target) === undefined
          ? []
          : [el("p", { class: "comment-on" }, ...(targetLine(first.target) ?? []))]),
        placement === "orphaned" &&
          el(
            "p",
            { class: "thread-flag" },
            "No longer on the page. The quote is what it pointed at when it was written.",
          ),
        el("p", { class: "comment-body" }, first.body),
        snapshot(first),
      ),
      replies.length > 0 &&
        el(
          "ol",
          { class: "replies", "aria-label": `Replies to ${first.author.label}` },
          ...replies.map((reply) =>
            el(
              "li",
              { class: "reply", id: itemId(reply.id) },
              el(
                "article",
                { class: "comment", "aria-labelledby": `${itemId(reply.id)}-author` },
                face(reply.author),
                meta(reply),
                el("p", { class: "comment-body" }, reply.body),
              ),
            ),
          ),
        ),
      isResolved && resolutionLine(resolution),
      controls.length > 0 && el("div", { class: "thread-actions" }, ...controls),
      error,
      el("div", { class: "reply-slot" }),
    );
    return item;
  }

  /**
   * What the comment pointed at, stored as its author saw it: the words with their context, the
   * part's label and the revision. It is all there is to read once the page has changed, so it is
   * shown whole, never shortened.
   */
  function snapshot(first: Comment): HTMLElement | false {
    const text = first.target?.text;
    if (text === undefined) return false;
    const id = `${itemId(first.id)}-snapshot`;
    const open = openSnapshots.has(first.id);
    const body = el(
      "div",
      { class: "snapshot", id, hidden: !open },
      el(
        "blockquote",
        { class: "snapshot-quote" },
        text.prefix,
        el("mark", {}, text.exact),
        text.suffix,
      ),
      el(
        "p",
        { class: "snapshot-meta" },
        first.target?.label === undefined ? "" : `In ${first.target.label}, `,
        `as written on revision ${first.revision}.`,
      ),
      offersRevision(first, onScreen, pinned) && openRevisionControl(first),
    );
    const toggle = button(
      open ? "Hide what it pointed at" : "Show what it pointed at",
      "snapshot",
      () => {
        if (openSnapshots.has(first.id)) openSnapshots.delete(first.id);
        else openSnapshots.add(first.id);
        const opened = openSnapshots.has(first.id);
        body.hidden = !opened;
        toggle.setAttribute("aria-expanded", String(opened));
        toggle.textContent = opened ? "Hide what it pointed at" : "Show what it pointed at";
      },
    );
    toggle.setAttribute("aria-expanded", String(open));
    toggle.setAttribute("aria-controls", id);
    return el("div", { class: "snapshot-area" }, toggle, body);
  }

  function openRevisionControl({ revision, target }: Comment): HTMLElement {
    const path = pinnedPath(revision, target?.path);
    if (pinned?.revision === revision && pinned.path === path)
      return el("p", { class: "snapshot-meta" }, `Revision ${revision} is showing beside this.`);
    return button(`Open revision ${revision}`, `pinned-${revision}`, () =>
      openRevision(revision, path),
    );
  }

  /** Shows an earlier revision in the frame, read-only: its files only, with no script. */
  function openRevision(revision: number, path: string): void {
    // The page the reader was on at the current revision, for the way back.
    if (pinned === undefined) returnTo = view?.path ?? "/";
    pinned = { revision, path };
    onScreen = revision;
    view = undefined;
    found.clear();
    revealFailed.clear();
    lastShown = "";
    frame()?.navigate(path);
    const back = el(
      "button",
      { type: "button", class: buttonClass("secondary") },
      "Back to the current revision",
    );
    back.addEventListener("click", () => {
      pinned = undefined;
      onScreen = head;
      pinnedNote.replaceChildren();
      frame()?.navigate(returnTo);
      render();
      start.focus();
    });
    pinnedNote.replaceChildren(
      el(
        "div",
        { class: "panel-pinned" },
        el(
          "p",
          {},
          el("strong", {}, `Showing revision ${revision}`),
          " as it was: read-only, without highlights. A page that needs its server shows only what it shipped.",
        ),
        back,
      ),
    );
    render();
    announce(`Revision ${revision} is showing in the page.`);
  }

  function meta(comment: Comment): HTMLParagraphElement {
    const self = comment.author.id === actor;
    const { label, kind, role } = comment.author;
    return el(
      "p",
      { class: "comment-meta" },
      el(
        "span",
        { class: "comment-author", id: `${itemId(comment.id)}-author` },
        self ? "You" : label,
        !self && kind === "agent" && " ",
        !self && kind === "agent" && el("span", { class: actorKindClass }, "Agent"),
      ),
      !self && role !== null && el("span", {}, roleName[role]),
      el("time", { datetime: comment.createdAt }, formatTime(comment.createdAt)),
      el("span", { class: "comment-revision" }, revisionWording(comment.revision, head)),
    );
  }

  function resolutionLine(resolution: Resolution): HTMLParagraphElement {
    const who =
      resolution.by === undefined
        ? undefined
        : resolution.by.id === actor
          ? "you"
          : resolution.by.label;
    return el(
      "p",
      { class: "thread-resolved" },
      who === undefined ? "Resolved" : `Resolved by ${who}`,
      resolution.at === undefined ? "" : ` · ${formatTime(resolution.at)}`,
    );
  }

  async function resolve(thread: Comment): Promise<void> {
    const current = thread.resolution ?? { state: "open", version: 0 };
    const resolved = current.state !== "resolved";
    const key = `${thread.id} ${resolved} ${current.version}`;
    const requestKey = resolveKeys.get(key) ?? crypto.randomUUID();
    resolveKeys.set(key, requestKey);
    const answer = await api.resolve(thread.id, {
      resolved,
      expected: current.version,
      requestKey,
    });
    if (answer.ok) {
      if (!readRefused) feed.wrote(answer.value);
      if (resolved) resolvedOpen = true;
      render();
      announce(resolved ? "Thread resolved." : "Thread reopened.");
      document.querySelector<HTMLElement>(`#${itemId(thread.id)} [data-focus="resolve"]`)?.focus();
      return;
    }
    const stale = staleResolution(answer.error);
    if (stale !== undefined && !readRefused) {
      // Someone changed it first: show the thread as it now stands and say who, before anything else.
      feed.wrote({
        ...thread,
        resolution: stale,
        changed: Math.max(thread.changed, stale.version),
      });
      if (stale.state === "resolved") resolvedOpen = true;
      render();
      announce(answer.error.message);
    }
    const item = document.getElementById(itemId(thread.id));
    const message = item?.querySelector<HTMLElement>(".thread-error");
    if (message) {
      message.hidden = false;
      message.textContent =
        stale === undefined ? resolveFailure(answer.error, resolved) : answer.error.message;
    }
  }

  // ---- Start ----------------------------------------------------------------------------------

  api.watchComments(
    () => feed.cursor,
    (result) => {
      const wasLoaded = loaded;
      const failure = result.ok ? undefined : result.error;
      let changed = false;
      if (result.ok) {
        changed = result.value.comments.length > 0;
        readRefused = false;
        // Heard only once this feed holds the threads, a failed read between pages included, and
        // only while the panel shows; closed, the bar's count says it.
        const heard = feed.received
          ? arrivals(feed.comments, result.value.comments, actor)
          : undefined;
        feed.page(result.value);
        if (heard !== undefined && panelShows()) announce(heard);
      } else if (["unauthenticated", "forbidden", "not-found"].includes(result.error.code)) {
        // A read refusal invalidates previously visible threads and their frame highlights.
        changed = feed.comments.size > 0;
        readRefused = true;
        annotate.hidden = true;
        setPicking(false);
        feed = commentFeed();
      }
      loaded = result.ok;
      if (wasLoaded && loaded && !changed) return;
      feedError.hidden = loaded;
      feedError.textContent = failure === undefined ? "" : unavailable(failure);
      if (!lost && !composer.closedForGood) {
        note.textContent = !loaded
          ? ""
          : canWrite
            ? "Select words in the page to comment on them, or choose what to comment on here."
            : "You can read comments here but not add them.";
      }
      if (wasLoaded !== loaded || changed) render();
    },
  );
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    void recheck();
  });

  return {
    togglePicker(enabled) {
      if (enabled !== picking) togglePicker();
    },
    disconnected() {
      annotate.hidden = true;
      setPicking(false);
    },
    connected(revision) {
      // A new document in the frame: it knows nothing yet, so it is told everything again.
      lastShown = "";
      view = undefined;
      found.clear();
      revealFailed.clear();
      // A document with the SDK is never a pinned revision, which runs no script.
      pinned = undefined;
      pinnedNote.replaceChildren();
      onScreen = revision;
      // A later document's base is learned again, from the read just below; the first is the one
      // the page was served with.
      if (hellos++ > 0) screenBaseKnown = false;
      showRevised();
      // The head may have moved since this panel read it, whatever revision the page reports:
      // ask the host on each document's hello, and never take the app's word for the head.
      void recheck();
      render();
    },
    refused(message) {
      channelNote.hidden = false;
      channelNote.textContent = message;
    },
    view(next) {
      const moved = view?.path !== next.path;
      view = next;
      const enabled =
        canWrite && !readRefused && !composer.closedForGood && next.picksElements === true;
      if (enabled === annotate.hidden || (moved && picking)) {
        annotate.hidden = !enabled;
        setPicking(false);
      }
      if (moved) {
        found.clear();
        revealFailed.clear();
      }
      render();
    },
    propose(target, point) {
      if (!canWrite || composer.closedForGood) return;
      if (composer.holdsDraft) {
        announce("Your comment is still open. Post or cancel it before starting another.");
        return composer.focus();
      }
      composer.close();
      if (picking) frame()?.picker("locked");
      if (picking && point && appFrame && aside) {
        const bounds = appFrame.getBoundingClientRect();
        const x = bounds.left + Math.max(0, Math.min(bounds.width, point.x));
        const width = aside.getBoundingClientRect().width;
        aside.style.setProperty(
          "--pick-x",
          `${x + width + 16 > innerWidth ? x - width - 10 : x + 10}px`,
        );
        aside.style.setProperty(
          "--pick-y",
          `${bounds.top + Math.max(0, Math.min(bounds.height, point.y))}px`,
        );
        aside.classList.add("picked-target");
      }
      start.hidden = true;
      composer.open(slot, { kind: "target", target, ...(picking && { revision: onScreen }) });
      composer.element.scrollIntoView({ block: "nearest" });
    },
    anchored(results) {
      let changed = false;
      for (const { id, found: here } of results) {
        if (found.get(id) !== here) {
          changed = true;
          if (here) revealFailed.delete(id);
        }
        found.set(id, here);
      }
      if (changed) render();
    },
    revealed(request, shown) {
      if (asked?.request !== request) return;
      const { id } = asked;
      asked = undefined;
      if (shown ? !revealFailed.delete(id) : revealFailed.has(id)) return;
      if (!shown) {
        revealFailed.add(id);
        announce("No longer on the page.");
      }
      render();
    },
    select(id) {
      const item = document.getElementById(itemId(id));
      if (item === null) return;
      focusQuietly(item, { scroll: true });
      item.classList.remove("thread-selected");
      void item.offsetWidth;
      item.classList.add("thread-selected");
    },
  };
}

const itemId = (id: CommentId) => `comment-${id}`;

/**
 * The author's initial on the host's avatar: a disc for a person, a rounded square for an agent.
 * Decorative: the name follows it.
 */
function face(author: Comment["author"]): HTMLSpanElement {
  const initial = [...author.label.trim()][0]?.toLocaleUpperCase() ?? "?";
  return el(
    "span",
    { class: `${avatarClass(author.kind === "agent")} comment-face`, "aria-hidden": "true" },
    initial,
  );
}

function button(label: string, focus: string, onClick: () => void): HTMLButtonElement {
  const control = el(
    "button",
    { type: "button", class: `${buttonClass("quiet", true)} thread-control`, "data-focus": focus },
    label,
  );
  control.addEventListener("click", onClick);
  return control;
}

/** One line naming what a target points at: the quote, the part's label, or the view. */
function targetLine(target: CommentTarget | undefined): (string | Node)[] | undefined {
  if (target === undefined) return undefined;
  const quote = target.text && el("q", {}, el("mark", {}, shorten(target.text.exact)));
  const label = target.label && shorten(target.label, 60);
  if (quote && label) return ["On ", quote, ` in ${label}`];
  if (quote) return ["On ", quote];
  if (label) return [`On ${label}`];
  if (target.path !== undefined) return [`On the view ${shorten(target.path, 60)}`];
  return undefined;
}

/** The current resolution a 409 stale-resolution carries, when that is what the failure is. */
function staleResolution(failure: Failure): Resolution | undefined {
  if (failure.code !== "stale-resolution") return undefined;
  const body = failure.body;
  if (typeof body !== "object" || body === null || !("resolution" in body)) return undefined;
  return Resolution.safeParse(body.resolution).data;
}
