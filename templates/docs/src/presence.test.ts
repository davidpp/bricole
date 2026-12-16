import { describe, expect, test } from "bun:test";
import { collab, getVersion, receiveTransaction, sendableSteps } from "prosemirror-collab";
import { EditorState, TextSelection } from "prosemirror-state";
import type { Step } from "prosemirror-transform";
import { schema } from "./doc/schema";
import { caretFits, cursorOf, placeCursor, readCursor, StepLog } from "./ui/presence";

// Two pages on one tab, each with prosemirror-collab as the editor has it. Steps reach the "server"
// (the confirmed list) in the order they are sent; each page receives them as the sync engine
// does, and records them in its StepLog as Collab's onConfirmed would. A cursor shared by one page
// is placed by the other and must land on the same words.

const doc = schema.nodeFromJSON({
  type: "doc",
  content: [
    {
      type: "paragraph",
      attrs: { id: "pres1", align: null },
      content: [{ type: "text", text: "The volunteers meet on Saturday." }],
    },
  ],
});

function page(client: string) {
  let state = EditorState.create({ doc, plugins: [collab({ version: 0, clientID: client })] });
  const log = new StepLog();
  return {
    get state() {
      return state;
    },
    /** Types `text` at the first occurrence of `before`'s start. */
    type(text: string, at: string) {
      state = state.apply(state.tr.insertText(text, find(state, at)));
    },
    select(words: string) {
      const from = find(state, words);
      state = state.apply(
        state.tr.setSelection(TextSelection.create(state.doc, from, from + words.length)),
      );
    },
    /** Steps the server confirmed, from this page's version on. */
    receive(steps: readonly Step[], clients: readonly string[]) {
      log.record("tab1", getVersion(state), steps);
      state = state.apply(
        receiveTransaction(state, [...steps], [...clients], { mapSelectionBackward: true }),
      );
    },
    log,
  };
}

function find(state: EditorState, words: string): number {
  let found = -1;
  state.doc.descendants((node, pos) => {
    if (found >= 0 || !node.isText) return;
    const at = node.text?.indexOf(words) ?? -1;
    if (at >= 0) found = pos + at;
  });
  if (found < 0) throw new Error(`"${words}" is not in the tab.`);
  return found;
}

const textAt = (state: EditorState, placed: { anchor: number; head: number } | undefined) =>
  placed === undefined
    ? undefined
    : state.doc.textBetween(
        Math.min(placed.anchor, placed.head),
        Math.max(placed.anchor, placed.head),
      );

/** Sends a page's unconfirmed steps to the server's list; both pages then receive them. */
function confirm(
  server: { steps: Step[]; clients: string[] },
  from: ReturnType<typeof page>,
  name: string,
) {
  const sendable = sendableSteps(from.state);
  if (sendable === null) return { steps: [], clients: [] };
  server.steps.push(...sendable.steps);
  server.clients.push(...sendable.steps.map(() => name));
  return { steps: sendable.steps, clients: sendable.steps.map(() => name) };
}

describe("cursors across remote steps", () => {
  test("a cursor sent before others' steps lands on the same words after them", () => {
    const server = { steps: [] as Step[], clients: [] as string[] };
    const ada = page("ada");
    const ben = page("ben");
    ada.select("Saturday");
    const shared = cursorOf("tab1", ada.state);
    expect(shared.version).toBe(0);

    // Ben types before Ada's words, twice, and the server confirms it before Ada's cursor arrives.
    ben.type("All ", "The");
    ben.type("new ", "volunteers");
    const sent = confirm(server, ben, "ben");
    ben.receive(sent.steps, sent.clients);
    expect(getVersion(ben.state)).toBe(2);

    expect(textAt(ben.state, placeCursor(shared, ben.state, ben.log))).toBe("Saturday");
  });

  test("the receiver's own unconfirmed typing shifts the cursor too", () => {
    const ada = page("ada");
    const ben = page("ben");
    ada.select("volunteers");
    const shared = cursorOf("tab1", ada.state);
    ben.type("Forty ", "volunteers");
    expect(sendableSteps(ben.state)).not.toBeNull();
    expect(textAt(ben.state, placeCursor(shared, ben.state, ben.log))).toBe("volunteers");
  });

  test("the sender's unconfirmed typing is taken out before the cursor is sent", () => {
    const server = { steps: [] as Step[], clients: [] as string[] };
    const ada = page("ada");
    const ben = page("ben");
    // Ada types before the words she then selects; the server has not confirmed it.
    ada.type("Twelve ", "volunteers");
    ada.select("Saturday");
    const shared = cursorOf("tab1", ada.state);
    expect(shared.version).toBe(0);
    // Ben has neither her typing nor anything else: her cursor is in his coordinates already.
    expect(textAt(ben.state, placeCursor(shared, ben.state, ben.log))).toBe("Saturday");
    // Once her step is confirmed and Ben has it, a cursor from before still lands right.
    const sent = confirm(server, ada, "ada");
    ben.receive(sent.steps, sent.clients);
    expect(textAt(ben.state, placeCursor(shared, ben.state, ben.log))).toBe("Saturday");
  });

  test("text typed against a selection's edges stays outside it, either way round", () => {
    const ada = page("ada");
    const ben = page("ben");
    ada.select("meet");
    const shared = cursorOf("tab1", ada.state);
    const backward = { ...shared, anchor: shared.head, head: shared.anchor };
    // Ben types right after "meet" and right before it, neither confirmed yet.
    ben.type("ing", " on");
    ben.type("will ", "meeting");
    expect(ben.state.doc.textContent).toBe("The volunteers will meeting on Saturday.");
    expect(textAt(ben.state, placeCursor(shared, ben.state, ben.log))).toBe("meet");
    const placed = placeCursor(backward, ben.state, ben.log);
    expect(textAt(ben.state, placed)).toBe("meet");
    expect(placed && placed.anchor > placed.head).toBe(true);
  });

  test("remote steps interleaved with the receiver's own confirmed steps", () => {
    const server = { steps: [] as Step[], clients: [] as string[] };
    const ada = page("ada");
    const ben = page("ben");
    ada.select("meet");
    const shared = cursorOf("tab1", ada.state);
    ben.type("Our ", "The");
    const first = confirm(server, ben, "ben");
    ben.receive(first.steps, first.clients);
    // Cal, a third page, deletes "The " meanwhile: Ben receives it after his own.
    const cal = page("cal");
    cal.receive(first.steps, first.clients);
    const from = find(cal.state, "The ");
    const tr = cal.state.tr.delete(from, from + 4);
    const calStep = tr.steps[0] as Step;
    ben.receive([calStep], ["cal"]);
    expect(ben.state.doc.textContent).toBe("Our volunteers meet on Saturday.");
    expect(textAt(ben.state, placeCursor(shared, ben.state, ben.log))).toBe("meet");
  });

  test("a cursor ahead of this page waits; one older than the log is not drawn", () => {
    const ben = page("ben");
    expect(placeCursor({ tab: "tab1", version: 3, anchor: 1, head: 1 }, ben.state, ben.log)).toBe(
      undefined,
    );
    // The log starts where this page started keeping it: an older version cannot be mapped.
    const ada = page("ada");
    ada.type("A ", "The");
    const step = sendableSteps(ada.state)?.steps ?? [];
    ben.log.record("tab1", 5, step);
    expect(placeCursor({ tab: "tab1", version: 2, anchor: 1, head: 1 }, ben.state, ben.log)).toBe(
      undefined,
    );
  });

  test("a caret stands only inside text", () => {
    const ben = page("ben");
    expect(caretFits(ben.state, 0)).toBe(false);
    expect(caretFits(ben.state, ben.state.doc.content.size)).toBe(false);
    expect(caretFits(ben.state, find(ben.state, "meet"))).toBe(true);
  });

  test("positions are kept inside the tab", () => {
    const ben = page("ben");
    const placed = placeCursor(
      { tab: "tab1", version: 0, anchor: 0, head: 9999 },
      ben.state,
      ben.log,
    );
    expect(placed).toEqual({ anchor: 0, head: ben.state.doc.content.size });
  });
});

describe("a peer's state", () => {
  test("is read only when it is a cursor", () => {
    expect(readCursor({ tab: "t1", v: 2, a: 4, h: 9 })).toEqual({
      tab: "t1",
      version: 2,
      anchor: 4,
      head: 9,
    });
    for (const junk of [
      null,
      "t1",
      [],
      {},
      { tab: "", v: 0, a: 0, h: 0 },
      { tab: "t1", v: -1, a: 0, h: 0 },
      { tab: "t1", v: 0, a: 1.5, h: 0 },
      { tab: "t1", v: 0, a: 0, h: "3" },
      { tab: "x".repeat(65), v: 0, a: 0, h: 0 },
    ])
      expect(readCursor(junk)).toBeUndefined();
  });
});
