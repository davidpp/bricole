// History, read from the same step log the editors write: what changed and who changed it
// (historyOf), the document or one tab as it stood at any rev (readAt), what changed since a rev
// (deltaSince), and restoring a tab to an earlier rev (restoreTab) as new steps on top of the
// current tab, so a restore is one more entry in the history and open pages rebase onto it like any
// other edit. History covers each tab's blocks. Titles, tab order and settings are not kept per
// rev: a read at an old rev shows them as they are now.
import { reopenSuggestions, suggestOnlyMessage, suggestsOnly } from "./suggestions";
import { and, count, desc, eq, gt, lt, max } from "drizzle-orm";
import { replaceSteps } from "./doc/diff";
import {
  blockHash,
  blockJson,
  checkDoc,
  type NodeJson,
  orderTabs,
  type TabMeta,
} from "./doc/document";
import { identified, newId } from "./doc/schema";
import {
  appendSteps,
  applySteps,
  currentBlocks,
  docOf,
  ensureBase,
  fileProblem,
  idProblem,
  idsOutside,
  tabAt,
} from "./log";
import { document, snapshots, steps, tabs } from "./schema";
import {
  authorOf,
  type BlockRead,
  type Caller,
  type Database,
  forbidden,
  headForWrite,
  invalid,
  noHead,
  nextRev,
  type Outcome,
  type Refusal,
  serverClient,
  type StepPost,
} from "./store";

const cannotRead = (): { ok: false } & Refusal => ({
  ok: false,
  error: "forbidden",
  message: "Your access does not include reading this document.",
});

const hashed = (list: readonly NodeJson[]): BlockRead[] =>
  list.map((node) => ({ h: blockHash(node), node }));

/** One accepted write on a tab: when, by whom (an act_ ID, never for a share link's visitor), how many steps. */
export type HistoryEntry = { rev: number; at: string; author: string | null; steps: number };

export type History = {
  tab: string;
  /** The rev the tab's history starts at: its creation, or the first write the log saw. */
  start: number;
  /** Newest first. */
  entries: HistoryEntry[];
  /** Older entries remain; ask again with `before` the last entry's rev. */
  more: boolean;
};

export const historyPage = 200;

/** A tab's writes, newest first, before `before` when given. */
export function historyOf(
  db: Database,
  caller: Caller,
  tab: string,
  before?: number,
  limit = historyPage,
): Outcome<History> {
  if (!caller.can("data.read")) return cannotRead();
  const row = db.select().from(tabs).where(eq(tabs.id, tab)).get();
  if (row === undefined) return invalid(`There is no tab ${tab}.`);
  const base = db
    .select({ rev: snapshots.rev })
    .from(snapshots)
    .where(and(eq(snapshots.tab, tab), eq(snapshots.version, 0)))
    .get();
  const rows = db
    .select({
      rev: steps.rev,
      at: max(steps.at),
      author: steps.author,
      steps: count(),
    })
    .from(steps)
    .where(
      before === undefined ? eq(steps.tab, tab) : and(eq(steps.tab, tab), lt(steps.rev, before)),
    )
    .groupBy(steps.rev, steps.author)
    .orderBy(desc(steps.rev))
    .limit(limit + 1)
    .all();
  const named = caller.kind !== "anonymous";
  return {
    ok: true,
    value: {
      tab,
      start: base?.rev ?? row.rev,
      entries: rows.slice(0, limit).map((entry) => ({
        rev: entry.rev,
        at: entry.at ?? "",
        author: named ? entry.author : null,
        steps: entry.steps,
      })),
      more: rows.length > limit,
    },
  };
}

/** The document at a rev: each tab that existed then, with its blocks as they were. */
export type DocumentAt = {
  rev: number;
  tabs: (TabMeta & { blocks: BlockRead[] })[];
};

/** The document, or only `tab`, at `rev`. A tab whose history does not reach `rev` is left out. */
export function readAt(
  db: Database,
  caller: Caller,
  rev: number,
  tab?: string,
): Outcome<DocumentAt> {
  if (!caller.can("data.read")) return cannotRead();
  const head = db.select().from(document).where(eq(document.key, "doc")).get();
  if (head === undefined) return noHead();
  if (rev < 1 || rev > head.rev) return invalid(`rev is from 1 to ${head.rev}.`);
  const rows = db
    .select()
    .from(tabs)
    .all()
    .filter((row) => (tab === undefined || row.id === tab) && (row.deleted ?? Infinity) > rev);
  const read: DocumentAt["tabs"] = [];
  for (const row of rows) {
    const list = tabAt(db, row.id, rev);
    if (list === undefined) continue;
    read.push({
      id: row.id,
      title: row.title,
      sort: row.sort,
      parent: row.parent,
      blocks: hashed(list),
    });
  }
  if (tab !== undefined && read.length === 0)
    return invalid(`Tab ${tab}'s versions do not reach rev ${rev}.`);
  // A sub-tab whose parent is not in this read stands at the top level.
  const ids = new Set(read.map((each) => each.id));
  return {
    ok: true,
    value: {
      rev,
      tabs: orderTabs(
        read.map((each) =>
          each.parent !== null && !ids.has(each.parent) ? { ...each, parent: null } : each,
        ),
      ),
    },
  };
}

/** One tab's changes since a rev: blocks added or changed, ids of blocks removed, and the order now. */
export type TabDelta = TabMeta & {
  version: number;
  /** True when the tab is new since `since`, or its history does not reach it: `blocks` is all of it. */
  whole: boolean;
  blocks: (BlockRead & { position: number })[];
  removed: string[];
  /** Every block id in the tab, in order. */
  order: string[];
};

export type Delta = { since: number; rev: number; tabs: TabDelta[]; deletedTabs: string[] };

const idOf = (node: NodeJson) => String(node.attrs?.["id"] ?? "");

/** What changed after `since`, tab by tab, for a reader that already holds the document at `since`. */
export function deltaSince(db: Database, caller: Caller, since: number): Outcome<Delta> {
  if (!caller.can("data.read")) return cannotRead();
  return db.transaction((tx) => {
    const head = tx.select().from(document).where(eq(document.key, "doc")).get();
    if (head === undefined) return noHead();
    if (since < 0 || since > head.rev) return invalid(`since is from 0 to ${head.rev}.`);
    const changed = tx.select().from(tabs).where(gt(tabs.rev, since)).all();
    const out: TabDelta[] = [];
    const deletedTabs: string[] = [];
    for (const row of changed) {
      const before = since === 0 ? undefined : tabAt(tx, row.id, since);
      if (row.deleted !== null) {
        if (before !== undefined) deletedTabs.push(row.id);
        continue;
      }
      const after = currentBlocks(tx, row.id);
      const old = new Map((before ?? []).map((node) => [idOf(node), blockHash(node)]));
      const blocks: TabDelta["blocks"] = [];
      after.forEach((node, position) => {
        const h = blockHash(node);
        if (before === undefined || old.get(idOf(node)) !== h) blocks.push({ position, h, node });
      });
      const present = new Set(after.map(idOf));
      out.push({
        id: row.id,
        title: row.title,
        sort: row.sort,
        parent: row.parent,
        version: row.version,
        whole: before === undefined,
        blocks,
        removed: [...old.keys()].filter((id) => !present.has(id)),
        order: after.map(idOf),
      });
    }
    return { ok: true as const, value: { since, rev: head.rev, tabs: out, deletedTabs } };
  });
}

/** Gives a new id to every block whose id `taken` holds, so a restored block never collides. */
export function freshIds(node: NodeJson, taken: ReadonlySet<string>): NodeJson {
  const id = node.attrs?.["id"];
  const attrs =
    identified.has(node.type) && typeof id === "string" && taken.has(id)
      ? { ...node.attrs, id: newId() }
      : node.attrs;
  return {
    ...node,
    ...(attrs === undefined ? {} : { attrs }),
    ...(node.content === undefined
      ? {}
      : { content: node.content.map((child) => freshIds(child, taken)) }),
  };
}

/**
 * Makes a tab hold its blocks as of `rev` again, as new steps from what it holds now. Answers the
 * new rev and the steps, for the live event; a tab that already matches answers the current rev
 * and no steps.
 */
export function restoreTab(
  db: Database,
  caller: Caller,
  tab: string,
  rev: number,
  now: Date,
): Outcome<{ rev: number; post?: StepPost; reopened?: boolean }> {
  if (!caller.can("data.write")) return forbidden();
  if (suggestsOnly(caller)) return { ok: false, error: "forbidden", message: suggestOnlyMessage };
  return db.transaction((tx) => {
    const row = tx.select().from(tabs).where(eq(tabs.id, tab)).get();
    if (row === undefined || row.deleted !== null) return invalid(`There is no tab ${tab}.`);
    const writable = headForWrite(tx);
    if (!writable.ok) return writable;
    const head = writable.value;
    if (rev < 1 || rev > head.rev) return invalid(`rev is from 1 to ${head.rev}.`);
    const target = tabAt(tx, tab, rev);
    if (target === undefined) return invalid(`Tab ${tab}'s versions do not reach rev ${rev}.`);
    const outside = idsOutside(tx, [tab]);
    const list = target.map((node) => freshIds(node, outside));
    ensureBase(tx, tab, row.rev);
    const before = docOf(currentBlocks(tx, tab));
    const made = replaceSteps(before, list);
    if (made.length === 0) return { ok: true as const, value: { rev: head.rev } };
    const after = applySteps(before, made);
    if ("failed" in after) return invalid(`The restore does not apply: ${after.failed}`);
    const problem =
      checkDoc(after.doc, new Set(), [before, docOf(list)]) ??
      fileProblem(tx, after.doc, [before, docOf(list)]) ??
      idProblem(tx, new Map([[tab, blockJson(after.doc)]]));
    if (problem !== undefined) return invalid(problem);
    const next = nextRev(tx, caller, now);
    if (next === undefined) return noHead();
    const client = serverClient();
    appendSteps(tx, {
      tab,
      from: row.version,
      steps: made,
      doc: after.doc,
      rev: next,
      client,
      author: authorOf(caller),
      at: now.toISOString(),
    });
    // A suggestion decided since `rev` comes back with its words: its record opens again.
    const reopened = reopenSuggestions(tx, after.doc) > 0;
    return {
      ok: true as const,
      value: {
        rev: next,
        post: { tab, version: row.version, steps: made.map((step) => step.toJSON()), client },
        ...(reopened ? { reopened } : {}),
      },
    };
  });
}
