// Accepting, rejecting and withdrawing one suggestion (src/suggestions.ts says who may), as steps
// the server makes on every tab that holds it, as they are now.
import { eq, isNull } from "drizzle-orm";
import { Transform } from "prosemirror-transform";
import { checkDoc } from "./doc/document";
import { suggestionPattern } from "./doc/schema";
import {
  acceptInto,
  rejectInto,
  type SuggestionPart,
  suggestionIds,
  suggestionParts,
  suggestionVersion,
  typedInDeleted,
} from "./doc/suggest";
import { appendSteps, currentBlocks, docOf, ensureBase } from "./log";
import { type Database, suggestions, tabs } from "./schema";
import {
  authorOf,
  type Caller,
  headForWrite,
  invalid,
  nextRev,
  noHead,
  type Refusal,
  serverClient,
  type StepPost,
} from "./store";
import { type Decision, decides, decisions, suggestOnlyMessage } from "./suggestions";

const states: Record<Decision, string> = {
  accept: "accepted",
  reject: "rejected",
  withdraw: "withdrawn",
};

/** A suggestion as it stands now, in every tab that holds it: what a stale decision is shown. */
export type Proposal = {
  id: string;
  version: string;
  /** Its words in each tab, as `read_doc` lists a suggestion's parts. */
  parts: (SuggestionPart & { title: string })[];
};

/** Why a decision was refused, when a caller acts on it: an agent's refusal code says which. */
export type DecideRefusal = { ok: false } & Refusal & {
    reason?: "changed" | "typed_in_deleted" | "gone";
    current?: Proposal;
  };

/**
 * Accepts, rejects or withdraws one suggestion, as steps the server makes on every tab that holds
 * it as it is now, in one rev, so words typed meanwhile are never lost to an accept made on an
 * older copy. An editor accepts and rejects, naming the `version` they read
 * (`suggestionVersion`); a suggestion changed since is refused with the current proposal. Its
 * author withdraws it. An accept is refused while someone's words sit inside what it deletes.
 * Answers the new rev, the tabs, and the steps when one tab changed, for the live event.
 */
export function decideSuggestion(
  db: Database,
  caller: Caller,
  id: unknown,
  decision: unknown,
  version: unknown,
  now: Date,
): { ok: true; value: { rev: number; tabs: string[]; post?: StepPost } } | DecideRefusal {
  if (typeof id !== "string" || !suggestionPattern.test(id))
    return invalid("id names a suggestion: s and ten letters or digits.");
  if (typeof decision !== "string" || !(decisions as readonly string[]).includes(decision))
    return invalid(`decision is ${decisions.join(", ")}.`);
  if (decision !== "withdraw" && typeof version !== "string")
    return invalid("version names the suggestion as you read it: read it again for its version.");
  if (!caller.can("data.write"))
    return {
      ok: false,
      error: "forbidden",
      message: "Your access lets you read this document, not edit it.",
    };
  return db.transaction((tx): ReturnType<typeof decideSuggestion> => {
    const row = tx.select().from(suggestions).where(eq(suggestions.id, id)).get();
    if (decision === "withdraw" ? row?.author !== authorOf(caller) : !decides(caller))
      return {
        ok: false,
        error: "forbidden",
        message:
          decision === "withdraw"
            ? "Only the person who made a suggestion withdraws it; an editor rejects it."
            : `${suggestOnlyMessage} You can withdraw your own.`,
      };
    const writable = headForWrite(tx);
    if (!writable.ok) return writable;
    // One suggestion may span tabs (one agent call, one whole-document write), and its words may
    // have moved to another tab with their block: every live tab holding it is decided together.
    const live = tx
      .select()
      .from(tabs)
      .where(isNull(tabs.deleted))
      .all()
      .map((tab) => ({ tab, before: docOf(currentBlocks(tx, tab.id)) }));
    const holding = live.filter(({ before }) => suggestionIds(before).has(id));
    if (holding.length === 0)
      return { ...invalid(`Suggestion ${id} is no longer in the document.`), reason: "gone" };
    const held = holding.map(({ tab, before }) => [tab.id, before] as const);
    const current = suggestionVersion(held, id);
    if (decision !== "withdraw" && version !== current) {
      return {
        ok: false,
        error: "conflict",
        reason: "changed",
        message:
          "This suggestion changed after you read it. Read it again as it is now, then accept or reject it.",
        current: {
          id,
          version: current,
          parts: suggestionParts(held, id).map(({ tab, ...words }) => ({
            tab,
            title: holding.find((each) => each.tab.id === tab)?.tab.title ?? "",
            ...words,
          })),
        },
      };
    }
    // Every tab is checked before any is written: a refusal leaves them all as they were.
    const made: { tab: (typeof live)[number]["tab"]; tr: Transform }[] = [];
    for (const { tab, before } of holding) {
      if (decision === "accept" && typedInDeleted(before, id))
        return {
          ok: false,
          error: "conflict",
          reason: "typed_in_deleted",
          message:
            "Someone has written inside the words this suggestion takes out, so accepting it would delete their words too. Reject it, or ask its author to suggest it again.",
        };
      const tr = new Transform(before);
      if (decision === "accept") acceptInto(tr, (each) => each === id);
      else rejectInto(tr, (each) => each === id);
      const problem = checkDoc(tr.doc, new Set(), [before]);
      if (problem !== undefined) return invalid(`Tab ${tab.id}: ${problem}`);
      made.push({ tab, tr });
    }
    const rev = nextRev(tx, caller, now);
    if (rev === undefined) return noHead();
    const client = serverClient();
    for (const { tab, tr } of made) {
      ensureBase(tx, tab.id, tab.rev);
      appendSteps(tx, {
        tab: tab.id,
        from: tab.version,
        steps: tr.steps,
        doc: tr.doc,
        rev,
        client,
        author: authorOf(caller),
        at: now.toISOString(),
      });
    }
    if (row !== undefined)
      tx.update(suggestions)
        .set({
          state: states[decision as Decision],
          decidedBy: authorOf(caller),
          decidedAt: now.toISOString(),
        })
        .where(eq(suggestions.id, id))
        .run();
    const [only] = made;
    return {
      ok: true,
      value: {
        rev,
        tabs: made.map(({ tab }) => tab.id),
        ...(made.length === 1 && only !== undefined
          ? {
              post: {
                tab: only.tab.id,
                version: only.tab.version,
                steps: only.tr.steps.map((step) => step.toJSON()),
                client,
              },
            }
          : {}),
      },
    };
  });
}
