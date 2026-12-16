// The page's side of editing together, with no DOM: prosemirror-collab per tab against the server's
// step log. Local steps go out one post at a time, against the tab's version; every answer, live
// event and catch-up comes back through ingest, which confirms this page's own steps by its client
// name and rebases what is still unconfirmed over everyone else's. Live events are at most once, so
// any gap (a rev skipped, a reconnect) is filled by reading the steps since the last whole rev.
// The page and the scripted clients of `scripts/collab.ts` both run this; only the transport and
// the way a state is made differ.
import { getVersion, receiveTransaction, sendableSteps } from "prosemirror-collab";
import type { Node } from "prosemirror-model";
import { type EditorState, type Transaction, TextSelection } from "prosemirror-state";
import { Step } from "prosemirror-transform";
import { editSteps, mergeVersions } from "../doc/diff";
import {
  maxChanges,
  maxStepBytes,
  type NodeJson,
  type Settings,
  sortKeyBetween,
  type TabMeta,
} from "../doc/document";
import { sourceEdit, toMarkdown } from "../doc/markdown";
import { schema } from "../doc/schema";
import type { CatchUp, Change, DocumentRead, LiveEvent, StepPost, Write, Written } from "../store";

/** What a step post answers: accepted with the catch-up since `since`, or why not. */
export type PostAnswer =
  | { ok: true; catchUp: CatchUp }
  | { ok: false; status: number; message: string; catchUp?: CatchUp };

export type Transport = {
  postSteps(body: StepPost & { since: number }): Promise<PostAnswer>;
  postChanges(write: Write & { id: string }): Promise<Written>;
  since(rev: number): Promise<CatchUp>;
  read(): Promise<DocumentRead>;
};

/** "failed": the server refused this page's edits; they stay here, unsent, until the page goes. */
export type SyncStatus = "saved" | "saving" | "offline" | "failed";

export type CollabOptions = {
  client: string;
  transport: Transport;
  /** A tab's state from its blocks at `version`, with the collab plugin under `client`. */
  make(blocks: readonly NodeJson[], version: number): EditorState;
  /** A tab's state changed here, by steps from elsewhere: show it if the tab is open. */
  onState?(tab: string, state: EditorState): void;
  /** The tab list or settings changed, or a tab went away. */
  onTabs?(tabs: TabMeta[], settings: Settings): void;
  onStatus?(status: SyncStatus): void;
  /**
   * The server refused some of this page's edits for what they do: sending stops, and every edit
   * stays on the page to copy out. The message says why.
   */
  onRefused?(message: string): void;
  /**
   * Others' steps arrived that changed the same blocks as this page's unconfirmed edits, in a way
   * that only merges by keeping both: both versions are in the tab, and `ids` names the blocks to
   * look at.
   */
  onConflict?(tab: string, ids: string[]): void;
  /**
   * A tab with edits of this page's that the server did not have yet was deleted elsewhere. The
   * deletion stands; the tab as this page had it is in `lost`, to download or restore as a new tab.
   */
  onLost?(lost: readonly LostTab[]): void;
  /** Steps the server confirmed in `tab`, from `version` on, as they apply to it: presence maps cursors through them. */
  onConfirmed?(tab: string, version: number, steps: readonly Step[]): void;
};

/**
 * A tab deleted elsewhere while it held this page's unsaved edits, as this page had it. `source`
 * is the Markdown text the person was writing, when the edits were that: it is what they download,
 * word for word, since parsing it may drop or normalize what they typed.
 */
export type LostTab = { id: string; title: string; doc: Node; source?: string };

/** A lost tab as its own Markdown file: its title, then the person's source text or its content. */
export const lostMarkdown = (tab: LostTab): string =>
  `# ${tab.title}\n\n${tab.source ?? toMarkdown(tab.doc)}`;

/** Marks a transaction that applied a Markdown source edit, or set right one that was rebased. */
const sourceMeta = "markdownSource";

/**
 * The transaction that makes a tab hold its Markdown source: `source` was written from `start`, the
 * tab's Markdown when it stood at `base`. Marked so that, until the server has its steps, steps
 * from others are merged with it rather than mapped through it (Collab.receive). `conflicts` names
 * the blocks both changed, kept twice.
 */
export function closeSource(
  state: EditorState,
  base: Node,
  start: string,
  source: string,
): { tr: Transaction; conflicts: string[] } {
  const { steps, conflicts } = sourceEdit(base, state.doc, start, source);
  const tr = state.tr;
  for (const step of steps) tr.step(step);
  return { tr: tr.setMeta(sourceMeta, true), conflicts };
}

/** How long a burst of typing gathers before it is sent, and the first and longest wait after a failure. */
const gather = 150;
const retry = 2000;
const maxRetry = 30_000;

export class Collab {
  readonly states = new Map<string, EditorState>();
  rev: number;
  private tabs: (TabMeta & { version: number })[];
  private settings: Settings;
  /** The document rev `tabs` and `settings` are as of: an older catch-up's never replace them. */
  private tabsAt: number;
  /** Tab and settings changes not yet sent, in order. */
  private changes: Change[] = [];
  /**
   * The changes posted with no answer yet, or whose answer was lost, under the id they went with:
   * sent again exactly as they were, so the server recognizes them if they landed.
   */
  private unanswered: { id: string; changes: Change[] } | undefined;
  /** Tabs deleted elsewhere that held this page's unsaved edits. */
  lost: LostTab[] = [];
  /** Tabs made on this page that the server does not have yet. */
  private readonly local = new Set<string>();
  /**
   * The local tabs whose creation has been posted and may have landed: deleting one of them sends
   * the deletion after the creation.
   */
  private readonly creating = new Set<string>();
  /** The most bytes of steps the next post carries: halved while the server refuses one as too large. */
  private budget = maxStepBytes;
  /** Why the server refused this page's edits; once set, nothing more is sent. */
  failed: string | undefined;
  /** After a failed send, the next waits until this time, doubling the wait each time. */
  private backoff = 0;
  private retryAt = 0;
  private sending = false;
  private fetching: Promise<void> | undefined;
  private fetchAgain = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private status: SyncStatus = "saved";
  private closed = false;

  private readonly options: CollabOptions;

  constructor(options: CollabOptions, doc: DocumentRead) {
    this.options = options;
    this.rev = doc.rev;
    this.tabsAt = doc.rev;
    this.settings = {
      lang: doc.lang,
      textFont: doc.textFont,
      headingFont: doc.headingFont,
      wide: doc.wide,
    };
    this.tabs = doc.tabs.map(({ id, title, sort, parent, version }) => ({
      id,
      title,
      sort,
      parent,
      version,
    }));
    for (const tab of doc.tabs)
      this.states.set(
        tab.id,
        options.make(
          tab.blocks.map((block) => block.node),
          tab.version,
        ),
      );
  }

  /** Stops sending on its own; send() and catchUp() still work when called. open() undoes it. */
  close(): void {
    this.closed = true;
    clearTimeout(this.timer);
  }

  /** Sends on its own again, starting with whatever waited while closed. */
  open(): void {
    this.closed = false;
    if (this.pending) this.schedule(0);
  }

  /** True while edits made here are not yet in the server's log. */
  get pending(): boolean {
    return (
      this.sending ||
      this.queued().length > 0 ||
      [...this.states.values()].some((state) => sendableSteps(state) !== null)
    );
  }

  /** A tab's state changed by a local edit (already in `states`): send its steps soon. */
  edited(): void {
    this.schedule(gather);
  }

  /** Tab or settings changes made here. A new tab's `content` change carries its first blocks. */
  change(changes: Change[]): void {
    for (const change of changes) {
      if (change.op === "content" && !this.states.has(change.tab)) {
        this.states.set(change.tab, this.options.make(change.blocks, 0));
        this.local.add(change.tab);
      } else if (change.op === "deleteTab") {
        this.states.delete(change.id);
        // A tab the server has not seen needs neither its creation nor its deletion sent, unless
        // its creation has been posted and may have landed: then the deletion follows it.
        const posted = this.creating.delete(change.id);
        if (this.local.delete(change.id) && !posted) {
          this.changes = this.changes.filter(
            (each) =>
              !(each.op === "tab" && each.id === change.id) &&
              !(each.op === "content" && each.tab === change.id),
          );
          continue;
        }
      }
      this.changes.push(change);
    }
    this.options.onTabs?.(this.shownTabs(), this.shownSettings());
    this.schedule(gather);
  }

  /** The tab changes not yet accepted: those posted and unanswered, then those not yet sent. */
  private queued(): Change[] {
    return [...(this.unanswered?.changes ?? []), ...this.changes];
  }

  /**
   * Makes a lost tab a new tab at the end of the top level, under its title and with its content
   * as this page had it, and lets it go from `lost`.
   */
  restore(id: string): string | undefined {
    const tab = this.lost.find((each) => each.id === id);
    if (tab === undefined) return undefined;
    this.drop(id);
    const top = this.shownTabs()
      .filter((each) => each.parent === null)
      .map((each) => each.sort)
      .toSorted();
    const fresh = `t${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
    const blocks: NodeJson[] = [];
    tab.doc.forEach((node) => blocks.push(node.toJSON() as NodeJson));
    this.change([
      {
        op: "tab",
        id: fresh,
        title: tab.title,
        sort: sortKeyBetween(top.at(-1) ?? null, null),
        parent: null,
      },
      { op: "content", tab: fresh, blocks },
    ]);
    return fresh;
  }

  /**
   * Keeps aside a tab's content this page had not applied when the tab was deleted elsewhere (the
   * Markdown source text), in place of what `lost` held for it: it is this page's latest version.
   */
  lose(tab: LostTab): void {
    this.lost = [...this.lost.filter((each) => each.id !== tab.id), tab];
    this.options.onLost?.(this.lost);
  }

  /** Lets a lost tab go. */
  drop(id: string): void {
    this.lost = this.lost.filter((each) => each.id !== id);
    this.options.onLost?.(this.lost);
  }

  /** A live event on the document's channel. */
  event(event: unknown): void {
    const value = event as Partial<
      LiveEvent & { tab: string; version: number; steps: unknown[]; client: string }
    >;
    if (typeof value?.rev !== "number" || value.rev <= this.rev) return;
    if (
      value.rev === this.rev + 1 &&
      typeof value.tab === "string" &&
      Array.isArray(value.steps) &&
      typeof value.version === "number" &&
      typeof value.client === "string"
    ) {
      const state = this.states.get(value.tab);
      if (state !== undefined && getVersion(state) === value.version) {
        this.receive(
          value.tab,
          value.steps.map(() => value.client as string),
          value.steps,
        );
        this.rev = value.rev;
        return;
      }
    }
    void this.catchUp();
  }

  /** After the live stream came back, or whenever events may have been missed. */
  catchUp(): Promise<void> {
    if (this.fetching !== undefined) {
      this.fetchAgain = true;
      return this.fetching;
    }
    this.fetching = (async () => {
      try {
        do {
          this.fetchAgain = false;
          const answer = await this.options.transport.since(this.rev);
          await this.ingest(answer);
          if (answer.more) this.fetchAgain = true;
        } while (this.fetchAgain);
      } catch {
        // The next event, reconnect or post catches up.
      } finally {
        this.fetching = undefined;
      }
    })();
    return this.fetching;
  }

  /** Applies a catch-up: steps this page does not have yet, then the tab list and settings. */
  async ingest(answer: CatchUp): Promise<void> {
    if (answer.since > this.rev) {
      // It starts past what this page holds; read from here instead.
      this.fetchAgain = true;
      return;
    }
    const byTab = new Map<string, CatchUp["steps"]>();
    for (const step of answer.steps) byTab.set(step.tab, [...(byTab.get(step.tab) ?? []), step]);
    let gap = false;
    for (const [tab, list] of byTab) {
      const state = this.states.get(tab);
      if (state === undefined) continue;
      const version = getVersion(state);
      const fresh = list.filter((step) => step.version >= version);
      if (fresh.length === 0) continue;
      if (fresh[0]?.version !== version) {
        gap = true;
        continue;
      }
      this.receive(
        tab,
        fresh.map((step) => step.client),
        fresh.map((step) => step.step),
      );
    }
    if (!gap) this.rev = Math.max(this.rev, answer.rev);
    else this.fetchAgain = true;
    // Answers can arrive out of order: a tab list older than the one shown would bring back a
    // deleted tab, or drop one made since, with its unsent edits. It changes no tab.
    if (answer.head < this.tabsAt) return;
    // Tabs this page lacks are read whole; their steps up to now are in what the read answers.
    // A tab deleted here, its deletion not yet accepted, stays away.
    const wanted = (id: string) =>
      !this.states.has(id) &&
      !this.queued().some((change) => change.op === "deleteTab" && change.id === id);
    const missing = answer.tabs.filter((tab) => wanted(tab.id));
    if (missing.length > 0) {
      const doc = await this.options.transport.read();
      // While the read was out, a newer tab list may have come, or this page deleted the tab;
      // a read older than this answer may not have the tab as it lists it.
      if (answer.head < this.tabsAt || doc.rev < answer.head) return;
      for (const tab of doc.tabs)
        if (wanted(tab.id) && missing.some((each) => each.id === tab.id))
          this.states.set(
            tab.id,
            this.options.make(
              tab.blocks.map((block) => block.node),
              tab.version,
            ),
          );
    }
    this.tabsAt = answer.head;
    const present = new Set(answer.tabs.map((tab) => tab.id));
    // A tab deleted elsewhere goes, its deletion wins; edits of this page's the server never had
    // are kept aside, with the title the tab had here.
    const titles = new Map(this.shownTabs().map((tab) => [tab.id, tab.title]));
    const lost: LostTab[] = [];
    for (const [id, state] of this.states)
      if (!present.has(id) && !this.local.has(id)) {
        if (sendableSteps(state) !== null)
          lost.push({ id, title: titles.get(id) ?? "Untitled", doc: state.doc });
        this.states.delete(id);
      }
    if (lost.length > 0) {
      this.lost = [...this.lost.filter((each) => !lost.some((tab) => tab.id === each.id)), ...lost];
      this.options.onLost?.(this.lost);
    }
    this.tabs = answer.tabs;
    this.settings = answer.settings;
    this.options.onTabs?.(this.shownTabs(), this.shownSettings());
  }

  /** The tabs as the server has them, with this page's changes not yet accepted laid over them. */
  shownTabs(): TabMeta[] {
    const tabs = new Map<string, TabMeta>(
      this.tabs.map(({ id, title, sort, parent }) => [id, { id, title, sort, parent }]),
    );
    for (const change of this.queued())
      if (change.op === "tab") {
        const before = tabs.get(change.id);
        tabs.set(change.id, {
          id: change.id,
          title: change.title ?? before?.title ?? "",
          sort: change.sort ?? before?.sort ?? "i",
          parent: change.parent === undefined ? (before?.parent ?? null) : change.parent,
        });
      } else if (change.op === "deleteTab") {
        tabs.delete(change.id);
        for (const [id, tab] of tabs)
          if (tab.parent === change.id) tabs.set(id, { ...tab, parent: null });
      }
    return [...tabs.values()].filter((tab) => this.states.has(tab.id));
  }

  shownSettings(): Settings {
    const settings = { ...this.settings };
    for (const change of this.queued())
      if (change.op === "settings") {
        const { op: _, ...rest } = change;
        Object.assign(settings, rest);
      }
    return settings;
  }

  private receive(tab: string, clients: string[], steps: unknown[]): void {
    const state = this.states.get(tab);
    if (state === undefined) return;
    let ours = 0;
    while (clients[ours] === this.options.client) ours++;
    const unconfirmed = sendableSteps(state)?.origins.slice(ours) ?? [];
    const confirmed = steps.map((json) => Step.fromJSON(schema, json));
    this.options.onConfirmed?.(tab, getVersion(state), confirmed);
    const tr = receiveTransaction(state, confirmed, clients);
    // Only this page's own steps acknowledged: nothing moved under the selection, and setting it
    // would drop the formatting toggled at the caret.
    if (ours < steps.length) keepSelection(state, tr);
    let next = state.apply(tr);
    // Mapped through a source edit's steps, typing inside a block the source moved or replaced
    // would be deleted with it; and typing here inside a block someone's source edit just moved
    // or replaced maps to nothing and is dropped. While this page's source edit is unconfirmed, or
    // when the rebase dropped a step of this page's, the tab is instead the merge of this page's
    // version and the server's from the version both had, as on closing the source.
    const rebased = tr.getMeta("rebased") as number | undefined;
    const dropped = rebased !== undefined && (sendableSteps(next)?.steps.length ?? 0) < rebased;
    if (rebased && (dropped || unconfirmed.some((origin) => origin.getMeta(sourceMeta)))) {
      const both = tr.docs[rebased] as Node;
      const server = tr.docs[rebased + steps.length - ours] ?? tr.doc;
      const { doc, conflicts } = mergeVersions(both, state.doc, server);
      if (!doc.eq(next.doc)) {
        const fix = next.tr;
        for (const step of editSteps(next.doc, doc)) fix.step(step);
        next = next.apply(fix.setMeta(sourceMeta, true).setMeta("addToHistory", false));
      }
      this.states.set(tab, next);
      this.options.onState?.(tab, next);
      if (conflicts.length > 0) this.options.onConflict?.(tab, conflicts);
      return;
    }
    this.states.set(tab, next);
    this.options.onState?.(tab, next);
  }

  private schedule(delay: number): void {
    if (this.closed || this.failed !== undefined) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.send(), Math.max(delay, this.retryAt - Date.now()));
  }

  private setStatus(status: SyncStatus): void {
    if (this.status === status) return;
    this.status = status;
    this.options.onStatus?.(status);
  }

  /** Sends what is waiting, one post at a time, until nothing is: tab changes first, then steps. */
  async send(): Promise<void> {
    if (this.sending || this.failed !== undefined) return;
    this.sending = true;
    this.setStatus("saving");
    try {
      for (;;) {
        if (this.failed !== undefined) break;
        if (this.queued().length > 0) {
          await this.sendChanges();
          continue;
        }
        const next = this.nextSendable();
        if (next === undefined) break;
        const { tab, sendable } = next;
        // Whole transactions, as many as fit the budget and at least one: the collab plugin
        // confirms as many as come back under this page's name, and the server checks the tab only
        // as the post leaves it, so no post ends between a change and the fix it made.
        const units = transactionsOf(sendable.steps, sendable.origins);
        let count = 0;
        let bytes = 0;
        let taken = 0;
        for (const unit of units) {
          if (taken > 0 && bytes + unit.bytes > this.budget) break;
          count += unit.steps;
          bytes += unit.bytes;
          taken++;
        }
        // A transaction larger than a post on its own, a paste of many blocks cut into steps of a
        // block each, goes in parts of whole steps: each of them leaves a doc the server takes.
        if (bytes > this.budget && count > 1) {
          const sizes = sendable.steps.slice(0, count).map(stepBytes);
          count = 0;
          bytes = 0;
          for (const size of sizes) {
            if (count > 0 && bytes + size > this.budget) break;
            count++;
            bytes += size;
          }
        }
        const out = sendable.steps.slice(0, count);
        const answer = await this.options.transport.postSteps({
          tab,
          version: sendable.version,
          steps: out.map((step) => step.toJSON()),
          client: this.options.client,
          since: this.rev,
        });
        if (answer.catchUp !== undefined) await this.ingest(answer.catchUp);
        if (answer.ok || answer.status === 409) continue;
        if (answer.status === 413 && count > 1) {
          this.budget = Math.max(1, Math.floor(bytes / 2));
          continue;
        }
        // Refused for what the steps do, or one step too large to send: keep every edit.
        this.fail(answer.message);
      }
      this.sending = false;
      if (this.failed !== undefined) return;
      this.budget = maxStepBytes;
      this.backoff = 0;
      this.retryAt = 0;
      this.setStatus("saved");
    } catch {
      this.sending = false;
      this.setStatus("offline");
      this.backoff = Math.min(this.backoff === 0 ? retry : this.backoff * 2, maxRetry);
      this.retryAt = Date.now() + this.backoff;
      this.schedule(this.backoff);
      return;
    }
    // Edits made while the last post was out.
    if (this.nextSendable() !== undefined || this.queued().length > 0) this.schedule(0);
  }

  /** Stops sending for good, the page's edits kept: the server will not take them as they are. */
  private fail(message: string): void {
    this.failed = message;
    clearTimeout(this.timer);
    this.setStatus("failed");
    this.options.onRefused?.(message);
  }

  /**
   * Posts the first waiting tab and settings changes, at most a write's worth, never splitting a
   * new tab's title from its first blocks, under a new id; or, after a failure, the same changes
   * under the same id, which the server takes as done if they landed. A refusal drops only changes
   * to tabs that are gone, else keeps them and stops sending.
   */
  private async sendChanges(): Promise<void> {
    if (this.unanswered === undefined) {
      let end = Math.min(this.changes.length, maxChanges);
      const after = (at: number, change: Change) =>
        change.op === "tab" &&
        this.changes.slice(at).some((later) => later.op === "content" && later.tab === change.id);
      while (end > 1 && this.changes.slice(0, end).some((change) => after(end, change))) end--;
      this.unanswered = {
        id: `w${crypto.randomUUID().replaceAll("-", "")}`,
        changes: this.changes.slice(0, end),
      };
      this.changes = this.changes.slice(end);
    }
    const { id: writeId, changes: out } = this.unanswered;
    const created = new Set<string>();
    for (const change of out)
      if (change.op === "content" && this.local.has(change.tab)) {
        created.add(change.tab);
        this.creating.add(change.tab);
      }
    let saved: Written;
    try {
      saved = await this.options.transport.postChanges({ id: writeId, changes: out });
    } catch (error) {
      if (!isRefusal(error)) throw error;
      // Refused, so nothing of it landed: what is sent next goes under a new id.
      this.unanswered = undefined;
      this.changes = [...out, ...this.changes];
      // A rename or move of a tab someone else deleted meanwhile is moot, not a lost edit: drop
      // those and send the rest. Anything else refused, content above all, stays here.
      await this.catchUp();
      const gone = (id: string) => !this.local.has(id) && !this.tabs.some((tab) => tab.id === id);
      const kept = this.changes.filter(
        (change) => !((change.op === "tab" || change.op === "deleteTab") && gone(change.id)),
      );
      if (kept.length < this.changes.length) this.changes = kept;
      else this.fail(error.message);
      return;
    }
    this.unanswered = undefined;
    for (const tab of created) {
      this.creating.delete(tab);
      this.local.delete(tab);
    }
    // A tab list read before this write landed would undo it here: only a later one is taken.
    this.tabsAt = Math.max(this.tabsAt, saved.rev);
    await this.catchUp();
  }

  private nextSendable() {
    for (const [tab, state] of this.states) {
      if (this.local.has(tab)) continue;
      const sendable = sendableSteps(state);
      if (sendable !== null) return { tab, sendable };
    }
    return undefined;
  }
}

/** A refusal the server gave for what was sent (4xx other than 409), as the transport throws it. */
export class Refused extends Error {
  readonly status: number;
  /** The refusal's body: a conflict carries the catch-up the sender needs. */
  readonly body: unknown;
  constructor(message: string, status: number, body?: unknown) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

/**
 * Maps this page's text selection through steps received from others as a peer's is drawn
 * (presence.ts): text typed against either edge of a range stays outside it, and text typed at a
 * caret lands before it. Mapped by default, a range's end would take in text typed after it.
 * A caret whose place survives keeps the formatting toggled at it (Cmd-B with nothing selected),
 * which received steps and a new selection would otherwise clear.
 */
function keepSelection(state: EditorState, tr: Transaction): void {
  const { selection } = state;
  if (!(selection instanceof TextSelection)) return;
  const { anchor, head, empty } = selection;
  const from = tr.mapping.map(Math.min(anchor, head), 1);
  const to = empty ? from : Math.max(tr.mapping.map(Math.max(anchor, head), -1), from);
  const [a, h] = anchor <= head ? [from, to] : [to, from];
  tr.setSelection(TextSelection.between(tr.doc.resolve(a), tr.doc.resolve(h)));
  if (empty && state.storedMarks && !tr.mapping.mapResult(anchor, 1).deleted && tr.selection.empty)
    tr.setStoredMarks(state.storedMarks);
}

const isRefusal = (error: unknown): error is Refused => error instanceof Refused;

/** A step's share of a post: its JSON and a comma. */
const stepBytes = (step: Step) =>
  new TextEncoder().encode(JSON.stringify(step.toJSON())).length + 1;

/**
 * Unconfirmed steps grouped by the transaction that made them, with their JSON's size. A
 * transaction a plugin appended (the block ids fixed after a split) goes with the one it followed.
 */
function transactionsOf(
  steps: readonly Step[],
  origins: readonly Transaction[],
): { steps: number; bytes: number }[] {
  const units: { steps: number; bytes: number }[] = [];
  steps.forEach((step, at) => {
    const origin = origins[at];
    const bytes = stepBytes(step);
    const last = units.at(-1);
    const joins =
      last !== undefined &&
      (origin === origins[at - 1] || origin?.getMeta("appendedTransaction") !== undefined);
    if (joins) {
      last.steps++;
      last.bytes += bytes;
    } else units.push({ steps: 1, bytes });
  });
  return units;
}
