// `bun scripts/collab.ts <artifact> <act_…> <act_…> [rounds]`: two scripted pages edit one published
// document at once over its real routes, and must end with identical documents. Each signs in as a
// fictional actor through the host's local /auth/dev (so: a local host under `bun run dev`, with
// DEV_SIGNIN on), enters the artifact's origin as a browser does, and runs the page's own sync
// engine (src/ui/collab.ts): both type into the same blocks, post interleaved steps, take the
// conflicts, rebase and send again. BRICOLE_URL picks the host (default http://localhost:8787).
// It prints no cookie or ticket.
import { collab } from "prosemirror-collab";
import { EditorState } from "prosemirror-state";
import { schema } from "../src/doc/schema";
import { api } from "../src/ui/api";
import { Collab } from "../src/ui/collab";
import { enter } from "./enter";

const [artifact, first, second, roundsArg] = process.argv.slice(2);
if (!artifact?.startsWith("art_") || !first?.startsWith("act_") || !second?.startsWith("act_")) {
  console.error("Usage: bun scripts/collab.ts <art_…> <act_…> <act_…> [rounds]");
  process.exit(2);
}
const rounds = Number(roundsArg ?? 40);

async function page(actor: string, client: string) {
  const { base, headers } = await enter(artifact as string, actor);
  const server = api(base, headers);
  const engine = new Collab(
    {
      client,
      transport: server.transport,
      make: (blocks, version) =>
        EditorState.create({
          doc: schema.nodeFromJSON({ type: "doc", content: blocks }),
          plugins: [collab({ version, clientID: client })],
        }),
      onRefused: (message) => console.error(`${client} was refused: ${message}`),
    },
    await server.transport.read(),
  );
  engine.close(); // This script decides when to send.
  return { engine, server };
}

/** Types at the end of a text block of the first tab: the block's index among the text blocks. */
function type(engine: Collab, tab: string, text: string, nth: number) {
  const state = engine.states.get(tab);
  if (!state) throw new Error(`No tab ${tab}.`);
  const ends: number[] = [];
  state.doc.forEach((node, offset) => {
    if (node.isTextblock) ends.push(offset + node.nodeSize - 1);
  });
  const at = ends[nth % ends.length];
  if (at === undefined) throw new Error("The tab has no text block.");
  engine.states.set(tab, state.apply(state.tr.insertText(text, at)));
}

const a = await page(first, `script-a-${crypto.randomUUID().slice(0, 8)}`);
const b = await page(second, `script-b-${crypto.randomUUID().slice(0, 8)}`);
const tab = [...a.engine.states.keys()][0];
if (tab === undefined) throw new Error("The document has no tab.");
const startRev = a.engine.rev;

let posts = 0;
const started = performance.now();
for (let round = 0; round < rounds; round++) {
  type(a.engine, tab, ` a${round}`, round % 2);
  type(b.engine, tab, ` b${round}`, (round + 1) % 2);
  // Interleave: sometimes both post on the same version, sometimes one runs ahead.
  const order = round % 3 === 0 ? [a, b] : round % 3 === 1 ? [b, a] : [a];
  await Promise.all(order.map((each) => each.engine.send()));
  posts += order.length;
}
for (let pass = 0; pass < 10 && (a.engine.pending || b.engine.pending); pass++) {
  await a.engine.send();
  await b.engine.send();
}
await a.engine.catchUp();
await b.engine.catchUp();

const stored = (await a.server.transport.read()).tabs.find((each) => each.id === tab);
const docA = JSON.stringify(a.engine.states.get(tab)?.doc.toJSON());
const docB = JSON.stringify(b.engine.states.get(tab)?.doc.toJSON());
const docS = JSON.stringify({ type: "doc", content: stored?.blocks.map((block) => block.node) });
const missing = Array.from({ length: rounds }, (_, round) => [` a${round}`, ` b${round}`])
  .flat()
  .filter((word) => !docS.includes(`${word} `) && !docS.includes(`${word}"`));
const same = docA === docB && docB === docS;
console.log(
  JSON.stringify(
    {
      artifact,
      tab,
      rounds,
      posts,
      revs: `${startRev} → ${a.engine.rev}`,
      identical: same,
      missing,
      ms: Math.round(performance.now() - started),
    },
    null,
    2,
  ),
);
process.exit(same && missing.length === 0 ? 0 : 1);
