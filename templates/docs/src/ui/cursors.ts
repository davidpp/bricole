// Others' cursors and selections drawn in the open tab: each peer's shared place, mapped to this
// page's state by presence.ts, as editor decorations in the person's hue.
import type { EditorState } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";
import { caretFits, hueOf, type Peer, placeCursor, readCursor, type StepLog } from "./presence";

/** The others' cursors and selections in the tab `state` shows, as decorations. */
export function cursorDecorations(
  tab: string,
  state: EditorState,
  peers: readonly Peer[],
  log: StepLog,
): DecorationSet {
  const decorations: Decoration[] = [];
  for (const peer of peers) {
    const cursor = readCursor(peer.state);
    if (cursor === undefined || cursor.tab !== tab) continue;
    const placed = placeCursor(cursor, state, log);
    if (placed === undefined) continue;
    const hue = hueOf(peer.actor);
    const from = Math.min(placed.anchor, placed.head);
    const to = Math.max(placed.anchor, placed.head);
    if (from < to)
      decorations.push(
        Decoration.inline(
          from,
          to,
          { class: `peer-selection peer-hue-${hue}` },
          { inclusiveEnd: false },
        ),
      );
    if (!caretFits(state, placed.head)) continue;
    decorations.push(
      Decoration.widget(placed.head, () => caret(peer.label, hue), {
        key: `peer-${peer.connection}-${hue}-${peer.label}`,
        side: -1,
        ignoreSelection: true,
      }),
    );
  }
  return DecorationSet.create(state.doc, decorations);
}

/** A caret with its owner's name above it: drawn by the editor, read by no screen reader. */
function caret(label: string, hue: number): HTMLElement {
  const mark = document.createElement("span");
  mark.className = `peer-caret peer-hue-${hue}`;
  mark.setAttribute("aria-hidden", "true");
  mark.contentEditable = "false";
  const name = document.createElement("span");
  name.className = "peer-name";
  name.textContent = label;
  mark.append(name);
  return mark;
}
