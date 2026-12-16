// The server's side of suggestions (src/doc/suggest.ts): who may make and decide them, the record
// of who made each. src/decide.ts accepts, rejects and withdraws one.
//
// The platform has no comment-only role. A contributor holds data.write, so the document itself
// makes a contributor's edits suggestions: their steps may only add or take back their own, and
// their whole-tab writes and agent edits become one. An editor or owner edits and decides. The
// two are told apart by one action, artifact.publish, which an editor holds and a contributor
// does not, and which a delegated token narrows the way it narrows data.write.
import { and, eq, inArray, ne } from "drizzle-orm";
import type { Node } from "prosemirror-model";
import { onlySuggests, suggestionIds } from "./doc/suggest";
import type { Tx } from "./log";
import { type Database, suggestions } from "./schema";

/** Who is asking, as src/store.ts's Caller has it; named here so the two modules stay apart. */
type Caller =
  | { readonly kind: "anonymous"; can(action: string): boolean }
  | { readonly kind: "person" | "agent"; readonly id: string; can(action: string): boolean };

export const decisions = ["accept", "reject", "withdraw"] as const;
export type Decision = (typeof decisions)[number];

const authorOf = (caller: Caller): string | null =>
  caller.kind === "anonymous" ? null : caller.id;

/** Whether the caller may only suggest: they write the document's data but do not publish it. */
export const suggestsOnly = (caller: Caller): boolean =>
  caller.can("data.write") && !caller.can("artifact.publish");

/** Whether the caller edits the document and decides its suggestions. */
export const decides = (caller: Caller): boolean =>
  caller.can("data.write") && caller.can("artifact.publish");

export const suggestOnlyMessage =
  "Your access lets you suggest changes to this document's words; an editor accepts them.";

/** Whether a suggestion id is the caller's: theirs on record, or new in this write. */
export function minePredicate(tx: Tx, caller: Caller, ids: ReadonlySet<string>) {
  const rows =
    ids.size === 0
      ? []
      : tx
          .select({ id: suggestions.id, author: suggestions.author })
          .from(suggestions)
          .where(inArray(suggestions.id, [...ids]))
          .all();
  const authors = new Map(rows.map((row) => [row.id, row.author]));
  const me = authorOf(caller);
  return (id: string) => !authors.has(id) || (me !== null && authors.get(id) === me);
}

/**
 * Why a write by `caller` from `before` to `after` is not theirs to make, or undefined. Only a
 * caller who may only suggest is checked: their write may add, change and take back their own
 * suggestions and nothing else.
 */
export function suggestionProblem(
  tx: Tx,
  caller: Caller,
  before: Node,
  after: Node,
): string | undefined {
  if (!suggestsOnly(caller)) return undefined;
  const ids = new Set([...suggestionIds(before), ...suggestionIds(after)]);
  return onlySuggests(before, after, minePredicate(tx, caller, ids))
    ? undefined
    : `${suggestOnlyMessage} Change words only, or ask an editor.`;
}

/**
 * Records the caller as the author of every suggestion in `after` the server has not seen, reopens
 * any it holds as decided (`reopenSuggestions`), and answers how many records that changed.
 */
export function registerSuggestions(
  tx: Tx,
  caller: Caller,
  tab: string,
  after: Node,
  now: Date,
): number {
  const ids = suggestionIds(after);
  if (ids.size === 0) return 0;
  const known = new Set(
    tx
      .select({ id: suggestions.id })
      .from(suggestions)
      .where(inArray(suggestions.id, [...ids]))
      .all()
      .map((row) => row.id),
  );
  let added = 0;
  for (const id of ids)
    if (!known.has(id)) {
      tx.insert(suggestions)
        .values({ id, tab, author: authorOf(caller), at: now.toISOString(), state: "open" })
        .run();
      added += 1;
    }
  return added + reopenSuggestions(tx, after);
}

/**
 * Opens again the record of every suggestion whose marks `after` holds but the record says was
 * decided: a restore, or an undo of an accept, brought its words back. The record keeps who made
 * it, so the restored card still names its author; the decision is cleared, to be made again.
 * Ids with no record are left alone: a restore never makes the restorer their author.
 */
export function reopenSuggestions(tx: Tx, after: Node): number {
  const ids = suggestionIds(after);
  if (ids.size === 0) return 0;
  const decided = tx
    .select({ id: suggestions.id })
    .from(suggestions)
    .where(and(inArray(suggestions.id, [...ids]), ne(suggestions.state, "open")))
    .all()
    .map((row) => row.id);
  if (decided.length === 0) return 0;
  tx.update(suggestions)
    .set({ state: "open", decidedBy: null, decidedAt: null })
    .where(inArray(suggestions.id, decided))
    .run();
  return decided.length;
}

/** A suggestion as GET api/suggestions answers it; `author` is null for a share link's visitor. */
export type SuggestionRecord = {
  id: string;
  tab: string;
  author: string | null;
  at: string;
  state: string;
};

/** The open suggestions the server has a record of. A card shows the ones still in the tab. */
export function listSuggestions(
  db: Database,
  caller: Caller,
):
  | { ok: true; value: { suggestions: SuggestionRecord[] } }
  | { ok: false; error: "forbidden"; message: string } {
  if (!caller.can("data.read"))
    return {
      ok: false,
      error: "forbidden",
      message: "Your access does not include reading this document.",
    };
  const rows = db.select().from(suggestions).where(eq(suggestions.state, "open")).all();
  const visitor = caller.kind === "anonymous";
  return {
    ok: true,
    value: {
      suggestions: rows.map((row) => ({
        id: row.id,
        tab: row.tab,
        author: visitor ? null : row.author,
        at: row.at,
        state: row.state,
      })),
    },
  };
}
