// Suggesting mode in the editor: every edit a person makes is rewritten, before it is applied, into
// the suggestion it stands for (src/doc/suggest.ts). The words they add are inserted, the words
// they delete are struck, and an edit that is not words alone is refused with a sentence. In
// editing mode, words typed inside someone's suggestion are plain words, never part of it.
import { isHistoryTransaction } from "prosemirror-history";
import type { EditorState, Transaction } from "prosemirror-state";
import { TextSelection } from "prosemirror-state";
import { Mapping, ReplaceAroundStep, ReplaceStep } from "prosemirror-transform";
import { boundSteps } from "../doc/diff";
import { schema } from "../doc/schema";
import { onlySuggests, suggestEdit } from "../doc/suggest";

export type SuggestingMode = {
  /** Whether this page's edits become suggestions. */
  on: boolean;
  /** Whether a suggestion is this person's own, on record or made on this page. */
  mine: (id: string) => boolean;
  /** Called with each id this page makes, so `mine` knows it. */
  made: (ids: readonly string[]) => void;
  /** Called with why an edit was not made. */
  refused: (message: string) => void;
};

let mode: SuggestingMode | null = null;

export function setSuggesting(next: SuggestingMode | null): void {
  mode = next;
}

/**
 * Whether this page only suggests. Commands that make blocks, chips or moves (the block menu, the
 * @ menu, the drag handle) are not offered then: a suggestion is words alone.
 */
export const suggestingOn = (): boolean => mode?.on === true;

/** Transactions that are not the person's own edit: others' steps, the source view, undo. */
const passThrough = (tr: Transaction) =>
  !tr.docChanged ||
  tr.getMeta("collab$") !== undefined ||
  tr.getMeta("markdownSource") !== undefined ||
  tr.getMeta("suggestion") !== undefined;

const suggestMarks = [schema.marks["suggest_insert"]!, schema.marks["suggest_delete"]!];

/**
 * What the editor applies in place of `tr`: the suggestion it stands for in Suggesting mode, or
 * `tr` with suggestion marks taken off the words it inserted otherwise. Null when the edit can't
 * be a suggestion.
 */
export function rewrite(state: EditorState, tr: Transaction): Transaction | null {
  const made = suggested(state, tr);
  return made && bounded(state, made);
}

/**
 * `tr`, or the same edit in steps the server stores: one step is one row of its log, so a paste of
 * many blocks, or their deletion, goes block by block. Others' steps are not this page's to cut,
 * and an undo or redo is not cut either: its history was worked out for the steps it has, and they
 * undo steps that were cut already.
 */
function bounded(state: EditorState, tr: Transaction): Transaction {
  if (tr.getMeta("collab$") !== undefined || isHistoryTransaction(tr)) return tr;
  const steps = boundSteps(state.doc, tr.steps);
  if (steps === tr.steps) return tr;
  const out = state.tr;
  for (const step of steps) out.step(step);
  out.setSelection(tr.selection.map(out.doc, new Mapping()));
  if (tr.storedMarksSet) out.setStoredMarks(tr.storedMarks);
  // Transaction keeps its metadata private, and a paste or a suggestion is told apart by it.
  for (const [key, value] of Object.entries((tr as unknown as { meta: object }).meta))
    out.setMeta(key, value);
  out.setTime(tr.time);
  return tr.scrolledIntoView ? out.scrollIntoView() : out;
}

function suggested(state: EditorState, tr: Transaction): Transaction | null {
  if (mode === null || passThrough(tr)) return tr;
  if (!mode.on) return isHistoryTransaction(tr) ? tr : plainInserts(tr);
  // Already only the person's own suggestions, as an undo of one is: applied as it is.
  if (onlySuggests(state.doc, tr.doc, mode.mine)) return tr;
  const made = suggestEdit(state.doc, tr.doc, { mine: mode.mine });
  if (typeof made === "string") {
    mode.refused(made);
    return null;
  }
  mode.made(made.ids);
  const out = state.tr;
  for (const step of made.steps) out.step(step);
  // Backspace leaves the caret before the words it struck, so the next one goes on; Delete and
  // typing leave it after them.
  const head = tr.selection.head;
  const forward = state.selection.empty && tr.selection.head === state.selection.head;
  const at = made.map(head, forward ? "after" : "before");
  out.setSelection(TextSelection.create(out.doc, Math.max(0, Math.min(at, out.doc.content.size))));
  out.setMeta("suggestion", true);
  if (tr.getMeta("addToHistory") === false) out.setMeta("addToHistory", false);
  return out.scrollIntoView();
}

/** Takes suggestion marks off the words a plain edit inserted, so they belong to no suggestion. */
function plainInserts(tr: Transaction): Transaction {
  const ranges: { from: number; to: number }[] = [];
  tr.steps.forEach((step, index) => {
    if (!(step instanceof ReplaceStep) && !(step instanceof ReplaceAroundStep)) return;
    const later = tr.mapping.slice(index + 1);
    step.getMap().forEach((_a, _b, from, to) => {
      if (to > from) ranges.push({ from: later.map(from, -1), to: later.map(to, 1) });
    });
  });
  let touched = false;
  for (const { from, to } of ranges)
    for (const type of suggestMarks)
      if (tr.doc.rangeHasMark(from, to, type)) {
        tr.removeMark(from, to, type);
        touched = true;
      }
  return touched ? tr.setMeta("suggestion", true) : tr;
}
