// Who else has the document open, and where they are in it, over the SDK's presence (live.presence):
// each page shares one small state, the tab it shows and its selection, and the host relays it,
// stamped with who sent it. Nothing is stored.
//
// A selection travels in confirmed coordinates: positions in the tab as the step log had it at the
// sender's collab version, without the sender's own steps the server does not have yet. A receiver
// maps them forward through the confirmed steps since that version, which the sync engine records
// (StepLog, fed by Collab's onConfirmed), then through its own unconfirmed steps, so a cursor stays
// on the same words whichever side moved them. A state ahead of this page waits for its steps.
// The SDK's server entry carries the shared types without the browser's globals, so the scripted
// clients and tests that run this module type-check without the DOM.
import type { Json, PresenceSender } from "@bricole/sdk/server";
import { getVersion, sendableSteps } from "prosemirror-collab";
import type { EditorState } from "prosemirror-state";
import { Mapping, type Step, type StepMap } from "prosemirror-transform";

/** Someone else on the document, as live.presence names them, with the last state they sent. */
export type Peer = PresenceSender & { readonly state: Json };

/** The part of the SDK's `live` presence uses: `bricole.live` in the page. */
export type PresenceLive = {
  presence(handlers?: {
    readonly onPeer?: (peer: Peer) => void;
    readonly onLeave?: (peer: Peer) => void;
  }): { set(state: Json): void; peers(): readonly Peer[]; stop(): void };
};

/** A page's place in the document: a tab and a selection at that tab's collab version. */
export type Cursor = {
  readonly tab: string;
  readonly version: number;
  readonly anchor: number;
  readonly head: number;
};

/** How many confirmed steps a tab keeps for mapping: a peer older than that is not drawn until it re-sends. */
const keep = 2000;

/** The confirmed steps' maps of each tab, from the version this page started keeping them. */
export class StepLog {
  private readonly tabs = new Map<string, { base: number; maps: StepMap[] }>();

  /** Steps confirmed in `tab` from `version` on. A gap (a tab read whole again) starts afresh. */
  record(tab: string, version: number, steps: readonly Step[]): void {
    let entry = this.tabs.get(tab);
    if (entry === undefined || entry.base + entry.maps.length !== version) {
      entry = { base: version, maps: [] };
      this.tabs.set(tab, entry);
    }
    for (const step of steps) entry.maps.push(step.getMap());
    const over = entry.maps.length - keep;
    if (over > 0) {
      entry.maps.splice(0, over);
      entry.base += over;
    }
  }

  /** The maps from version `from` to `to`, or undefined when this page does not hold them all. */
  between(tab: string, from: number, to: number): readonly StepMap[] | undefined {
    if (from === to) return [];
    const entry = this.tabs.get(tab);
    if (entry === undefined || from < entry.base || to > entry.base + entry.maps.length)
      return undefined;
    return entry.maps.slice(from - entry.base, to - entry.base);
  }
}

/** This page's selection in `tab`, in confirmed coordinates: its own unsent steps taken back out. */
export function cursorOf(tab: string, state: EditorState): Cursor {
  const unconfirmed = sendableSteps(state)?.steps ?? [];
  const back = new Mapping();
  for (let at = unconfirmed.length - 1; at >= 0; at--)
    back.appendMap((unconfirmed[at] as Step).getMap().invert());
  const { anchor, head } = state.selection;
  return { tab, version: getVersion(state), anchor: back.map(anchor), head: back.map(head) };
}

/**
 * A peer's cursor placed in this page's state of its tab: forward through the confirmed steps
 * since its version, then this page's unconfirmed ones, kept inside the document. Undefined while
 * the peer is ahead of this page, or behind what the log keeps.
 */
export function placeCursor(
  cursor: Cursor,
  state: EditorState,
  log: StepLog,
): { anchor: number; head: number } | undefined {
  const version = getVersion(state);
  if (cursor.version > version) return undefined;
  const maps = log.between(cursor.tab, cursor.version, version);
  if (maps === undefined) return undefined;
  const mapping = new Mapping([...maps]);
  for (const step of sendableSteps(state)?.steps ?? []) mapping.appendMap(step.getMap());
  const size = state.doc.content.size;
  const at = (pos: number, assoc: number) => Math.min(Math.max(mapping.map(pos, assoc), 0), size);
  if (cursor.anchor === cursor.head) {
    const caret = at(cursor.head, 1);
    return { anchor: caret, head: caret };
  }
  // A selection keeps to what the peer selected: text typed against either edge stays outside it.
  const forward = cursor.anchor < cursor.head;
  const from = at(forward ? cursor.anchor : cursor.head, 1);
  const to = Math.max(at(forward ? cursor.head : cursor.anchor, -1), from);
  return forward ? { anchor: from, head: to } : { anchor: to, head: from };
}

/**
 * Whether a caret can stand at `pos`: inside text, not between blocks, where a whole image, chart
 * or tab selection's head sits and a caret would push the blocks apart.
 */
export function caretFits(state: EditorState, pos: number): boolean {
  return state.doc.resolve(pos).parent.inlineContent;
}

/** The state this page shares: short keys, since the host caps a message at 2 KiB. */
const wire = (cursor: Cursor): Json => ({
  tab: cursor.tab,
  v: cursor.version,
  a: cursor.anchor,
  h: cursor.head,
});

const count = (value: Json | undefined): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

/** A peer's state as a cursor, or undefined: it is anyone's JSON, so nothing is taken on trust. */
export function readCursor(state: Json): Cursor | undefined {
  if (typeof state !== "object" || state === null || Array.isArray(state)) return undefined;
  const { tab, v, a, h } = state;
  if (typeof tab !== "string" || tab.length === 0 || tab.length > 64) return undefined;
  if (!count(v) || !count(a) || !count(h)) return undefined;
  return { tab, version: v, anchor: a, head: h };
}

/** Five hues from the page's ink tokens, green left to interaction; a person keeps theirs on every page. */
export const hues = 5;
export function hueOf(actor: string): number {
  let hash = 0;
  for (const char of actor) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) >>> 0;
  return hash % hues;
}

/** The page's presence: what it shares and whom it hears. Without live (a share link) it is idle. */
export class Here {
  private readonly presence: ReturnType<PresenceLive["presence"]> | undefined;
  private last = "";

  constructor(live: PresenceLive | undefined, onPeers: (peers: readonly Peer[]) => void) {
    const changed = () => onPeers(this.presence?.peers() ?? []);
    this.presence = live?.presence({ onPeer: changed, onLeave: changed });
  }

  /**
   * Shares this page's place, when it moved. The SDK sends the latest within the host's rate, so
   * a burst of typing costs at most its limit; a state never set would leave this page unseen.
   */
  share(cursor: Cursor): void {
    const text = JSON.stringify(wire(cursor));
    if (this.presence === undefined || text === this.last) return;
    this.last = text;
    this.presence.set(wire(cursor));
  }

  peers(): readonly Peer[] {
    return this.presence?.peers() ?? [];
  }

  stop(): void {
    this.presence?.stop();
  }
}
