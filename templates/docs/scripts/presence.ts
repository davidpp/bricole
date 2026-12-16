// `bun scripts/presence.ts <artifact> <act_…> <act_…>`: two scripted pages open one published document
// and see each other through the host's presence relay. Each enters as a fictional actor (see
// scripts/enter.ts: a local host under `bun run dev`), opens the artifact's event stream as the SDK
// does, and runs the page's own presence and sync code (src/ui/presence.ts, src/ui/collab.ts). The
// first selects words and shares where it is; the second hears it under the host's name for that
// actor, then types before those words and saves; the first page's cursor, mapped through the
// confirmed steps, must still cover the same words. Closing the second page's stream must reach the
// first as a leave. It prints no cookie or ticket.
import { collab, getVersion } from "prosemirror-collab";
import { EditorState, TextSelection } from "prosemirror-state";
import { schema } from "../src/doc/schema";
import { api } from "../src/ui/api";
import { Collab } from "../src/ui/collab";
import {
  cursorOf,
  Here,
  type Peer,
  type PresenceLive,
  placeCursor,
  readCursor,
  StepLog,
} from "../src/ui/presence";
import { enter } from "./enter";

const [artifact, first, second] = process.argv.slice(2);
if (!artifact?.startsWith("art_") || !first?.startsWith("act_") || !second?.startsWith("act_")) {
  console.error("Usage: bun scripts/presence.ts <art_…> <act_…> <act_…>");
  process.exit(2);
}

/**
 * The artifact's event stream as `bricole.live` carries presence: the SDK's frame out, the
 * platform channel's presence and leave events in. No rate pacing: this script sets a handful of
 * states, far under the host's limit.
 */
function liveOn(socket: WebSocket): PresenceLive {
  return {
    presence(handlers = {}) {
      const peers = new Map<string, Peer>();
      socket.addEventListener("message", (message) => {
        const envelope = JSON.parse(String(message.data)) as {
          channel?: string;
          event?: { type?: string; from?: Peer; data?: Peer["state"] };
        };
        const { event } = envelope;
        if (envelope.channel !== "bricole" || event?.from === undefined) return;
        const { connection } = event.from;
        if (event.type === "leave") {
          const peer = peers.get(connection);
          peers.delete(connection);
          if (peer) handlers.onLeave?.(peer);
        } else if (event.type === "presence") {
          const peer: Peer = { ...event.from, state: event.data ?? null };
          peers.set(connection, peer);
          handlers.onPeer?.(peer);
        }
      });
      return {
        set: (state) => socket.send(JSON.stringify({ type: "presence", data: state })),
        peers: () => [...peers.values()],
        stop: () => undefined,
      };
    },
  };
}

async function page(actor: string, client: string) {
  const { base, headers } = await enter(artifact as string, actor);
  const server = api(base, headers);
  const log = new StepLog();
  const engine = new Collab(
    {
      client,
      transport: server.transport,
      make: (blocks, version) =>
        EditorState.create({
          doc: schema.nodeFromJSON({ type: "doc", content: blocks }),
          plugins: [collab({ version, clientID: client })],
        }),
      onConfirmed: (tab, version, steps) => log.record(tab, version, steps),
    },
    await server.transport.read(),
  );
  engine.close(); // This script decides when to send.
  const url = new URL("__bricole/events", base);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  // Bun's WebSocket takes headers: the cookie the artifact's origin set, as a browser sends it.
  const socket = new WebSocket(url.href, { headers } as unknown as string[]);
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve());
    socket.addEventListener("error", () => reject(new Error(`${actor}'s stream did not open.`)));
  });
  const heard: string[] = [];
  const here = new Here(liveOn(socket), () => heard.push("peers"));
  return { engine, here, socket, log, heard };
}

async function until(what: string, ready: () => boolean, ms = 5000): Promise<void> {
  const end = performance.now() + ms;
  while (!ready()) {
    if (performance.now() > end) throw new Error(`Timed out waiting for ${what}.`);
    await Bun.sleep(25);
  }
}

const a = await page(first, `script-a-${crypto.randomUUID().slice(0, 8)}`);
const b = await page(second, `script-b-${crypto.randomUUID().slice(0, 8)}`);
const tab = [...a.engine.states.keys()][0];
if (tab === undefined) throw new Error("The document has no tab.");

// Page A selects the last word of the tab's first text block that has two words or more.
const stateA = a.engine.states.get(tab) as EditorState;
let range: { from: number; to: number } | undefined;
stateA.doc.descendants((node, pos) => {
  if (range !== undefined || !node.isTextblock) return range === undefined;
  const text = node.textContent;
  const word = text.trimEnd().match(/(\S+)$/u);
  if (word?.index === undefined || word.index === 0) return false;
  range = { from: pos + 1 + word.index, to: pos + 1 + word.index + (word[1]?.length ?? 0) };
  return false;
});
if (range === undefined) throw new Error("The tab has no text block of two words.");
const selected = stateA.apply(
  stateA.tr.setSelection(TextSelection.create(stateA.doc, range.from, range.to)),
);
a.engine.states.set(tab, selected);
const words = selected.doc.textBetween(range.from, range.to);
a.here.share(cursorOf(tab, selected));
// Page B shares its own place too: a page that never sets a state is not listed.
b.here.share(cursorOf(tab, b.engine.states.get(tab) as EditorState));

await until("B to hear A", () => b.here.peers().some((peer) => peer.actor === first));
await until("A to hear B", () => a.here.peers().some((peer) => peer.actor === second));
const ofA = b.here.peers().find((peer) => peer.actor === first) as Peer;
const cursorA = readCursor(ofA.state);
if (cursorA === undefined) throw new Error("A's state is not a cursor.");

// Page B types at the start of the block A is in, and the server confirms it.
const stateB = b.engine.states.get(tab) as EditorState;
const blockStart = stateB.doc.resolve(range.from).start();
b.engine.states.set(tab, stateB.apply(stateB.tr.insertText("Fictional note: ", blockStart)));
await b.engine.send();
await b.engine.catchUp();
const afterB = b.engine.states.get(tab) as EditorState;
const placed = placeCursor(cursorA, afterB, b.log);
const landed =
  placed === undefined
    ? undefined
    : afterB.doc.textBetween(
        Math.min(placed.anchor, placed.head),
        Math.max(placed.anchor, placed.head),
      );

// B's page closes: A hears it leave.
b.socket.close(1000, "The script is done.");
await until("A to hear B leave", () => !a.here.peers().some((peer) => peer.actor === second));
a.socket.close(1000, "The script is done.");

const ok = landed === words && placed !== undefined && cursorA.version < getVersion(afterB);
console.log(
  JSON.stringify(
    {
      artifact,
      tab,
      aHeardBAs: a.heard.length > 0 ? "listed, then left" : "never",
      bHeardA: { label: ofA.label, version: cursorA.version, anchor: cursorA.anchor },
      selected: words,
      bVersionAfterTyping: getVersion(afterB),
      landedOn: landed,
      ok,
    },
    null,
    2,
  ),
);
process.exit(ok ? 0 : 1);
