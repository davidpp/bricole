// The agent tools against the document's tables. Every write goes the way the page's own edits go:
// each tab it changes becomes the steps its ops took, one or more per op, appended to the log under
// one new rev, and the live event carries them, so open pages see the agent's words arrive and
// rebase a person's unsent typing over them without losing it.
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import type { Node } from "prosemirror-model";
import type { Step } from "prosemirror-transform";
import { boundSteps, maxStepJson, replaceSteps, stepsFit } from "../doc/diff";
import {
  blockHash,
  blockJson,
  checkDoc,
  maxBlockBytes,
  maxTitle,
  type NodeJson,
  orderTabs,
  sortKeyBetween,
} from "../doc/document";
import { deltaSince, freshIds, readAt } from "../history";
import {
  appendSteps,
  applySteps,
  currentBlocks,
  docOf,
  ensureBase,
  fileProblem,
  idProblem,
  withFileFacts,
  idsOutside,
  tabAt,
  type Tx,
} from "../log";
import {
  agentCalls,
  blocks,
  type Database,
  document,
  requests,
  steps,
  suggestions,
  tabs,
} from "../schema";
import {
  authorOf,
  type Caller,
  headForWrite,
  nextRev,
  serverClient,
  type StepPost,
} from "../store";
import { type Me, readSource, sourceBlocks } from "./content";
import { type History, runOps, type WorkTab } from "./ops";
import { findText, locate, type OutlineBlock, outlineOf, textOf, topAt, viewOf } from "./outline";
import { Refused, refuse, refusalOf, type ToolRefusal } from "./refusal";
import { isTemplate, templateNames, templates } from "./templates";
import {
  newSuggestionId,
  onlySuggests,
  shapeRefusal,
  suggestEdit,
  suggestionIds,
  suggestionParts,
  suggestionsIn,
  suggestionVersion,
} from "../doc/suggest";
import { decideSuggestion } from "../decide";
import {
  minePredicate,
  registerSuggestions,
  suggestOnlyMessage,
  suggestsOnly,
} from "../suggestions";

export type ToolOutcome<T = Record<string, unknown>> =
  | { ok: true; value: T; post?: StepPost; rev?: number; request?: { id: string; state: string } }
  | { ok: false; refusal: ToolRefusal };

type Args = Record<string, unknown>;

/** The rows a page of the outline holds at most. */
export const outlinePage = 200;
/** The most matches a search answers. */
export const maxHits = 100;

const opIdPattern = /^[A-Za-z0-9_-]{8,64}$/;

export function attempt(run: () => ToolOutcome): ToolOutcome {
  try {
    return run();
  } catch (error) {
    if (error instanceof Refused) return { ok: false, refusal: refusalOf(error) };
    throw error;
  }
}

function canRead(caller: Caller): void {
  if (!caller.can("data.read"))
    refuse("forbidden", "Your access does not include reading this document.");
}
function canWrite(caller: Caller): void {
  if (!caller.can("data.write"))
    refuse("forbidden", "Your access lets you read this document, not edit it.");
}

type TabRow = typeof tabs.$inferSelect;

function liveTabs(tx: Tx): TabRow[] {
  return orderTabs(tx.select().from(tabs).where(isNull(tabs.deleted)).all());
}

function pendingOf(doc: Node): { id: string; intent: string }[] {
  const out: { id: string; intent: string }[] = [];
  doc.descendants((node) => {
    if (node.type.name === "pending")
      out.push({ id: String(node.attrs["id"]), intent: String(node.attrs["intent"]) });
    return !node.isTextblock;
  });
  return out;
}

/** The document's past, as the guards and restore read it, inside the write's transaction. */
function historyOf(
  tx: Tx,
  caller: Caller,
  rev: number,
  rows: readonly TabRow[],
  now: ReadonlyMap<string, Node>,
): History {
  const cache = new Map<string, Node | undefined>();
  const docAt = (tab: string, at: number) => {
    const key = `${tab}@${at}`;
    if (!cache.has(key)) {
      const list = at < 1 ? undefined : tabAt(tx, tab, at);
      cache.set(key, list === undefined ? undefined : docOf(list));
    }
    return cache.get(key);
  };
  const tabRev = (tab: string) => rows.find((row) => row.id === tab)?.rev ?? rev;
  const blockAt = (tab: string, at: number, id: string) => {
    if (at >= tabRev(tab)) {
      const found = now.get(tab) === undefined ? undefined : locate(now.get(tab) as Node, id);
      return found === undefined ? null : (found.node.toJSON() as NodeJson);
    }
    const doc = docAt(tab, at);
    if (doc === undefined) return undefined;
    const found = locate(doc, id);
    return found === undefined ? null : (found.node.toJSON() as NodeJson);
  };
  return {
    rev,
    tabRev,
    blockAt,
    othersLast(tab, id) {
      const me = authorOf(caller);
      const current = now.get(tab);
      const standing = current === undefined ? undefined : locate(current, id)?.node.toJSON();
      const writes = tx
        .selectDistinct({ rev: steps.rev, author: steps.author })
        .from(steps)
        .where(eq(steps.tab, tab))
        .orderBy(desc(steps.rev))
        .limit(50)
        .all();
      for (const write of writes) {
        const before = blockAt(tab, write.rev - 1, id);
        if (before === undefined) return true;
        if (JSON.stringify(before) !== JSON.stringify(standing ?? null)) return write.author !== me;
      }
      // Never changed by a step: it came with the tab, written by whoever made it.
      return true;
    },
    restored(tab, at) {
      const list = tabAt(tx, tab, at);
      if (list === undefined) return undefined;
      const outside = idsOutside(tx, [tab]);
      return list.map((node) => freshIds(node, outside));
    },
  };
}

/**
 * Writes the tabs the ops left as one new rev: a new tab's first blocks, and each changed tab as the
 * steps its ops took, then the smallest steps for what came after them (a file's size and name).
 * A tab without steps (a skeleton, a restore) becomes the smallest steps from it as it stands.
 * Answers the rev, and the steps when one tab changed alone.
 */
function commit(
  tx: Tx,
  caller: Caller,
  now: Date,
  work: ReadonlyMap<string, WorkTab>,
  rows: readonly TabRow[],
  extra?: { deleted?: readonly string[]; renamed?: ReadonlyMap<string, string> },
): { rev: number; post?: StepPost } | undefined {
  const stored = new Map(rows.map((row) => [row.id, row]));
  const changed: { tab: string; from: number; steps: Step[]; doc: Node }[] = [];
  const written = new Map<string, NodeJson[]>();
  for (const tab of work.values()) {
    const row = stored.get(tab.id);
    const list = blockJson(tab.doc);
    if (row === undefined) {
      const problem = checkDoc(tab.doc, new Set(), []);
      if (problem !== undefined) refuse("invalid_doc", `Tab ${tab.id}: ${problem}`);
      const files = fileProblem(tx, tab.doc, []);
      if (files !== undefined) refuse("file_none", files);
      written.set(tab.id, list);
      continue;
    }
    const before = docOf(currentBlocks(tx, tab.id));
    if (before.eq(tab.doc)) continue;
    let made: Step[];
    if (tab.steps === undefined) made = replaceSteps(before, list);
    else {
      const taken = applySteps(before, tab.steps);
      if ("failed" in taken) return refuse("invalid_doc", `Tab ${tab.id}: ${taken.failed}`);
      // An op's insert carries every block it wrote in one step: split, it stays a storable row.
      made = [...boundSteps(before, tab.steps), ...replaceSteps(taken.doc, list)];
    }
    if (made.length === 0) continue;
    // Each step is one row of the log, whatever the doc comes to: a block too large for one, made by
    // an op and removed by a later one, would otherwise reach the log on its own.
    if (!stepsFit(before, made))
      refuse(
        "too_large",
        `Tab ${tab.id}: one step of this edit carries more than ${maxStepJson} bytes; a block is at most ${maxBlockBytes}.`,
        { limit: maxStepJson },
      );
    const after = applySteps(before, made);
    if ("failed" in after) return refuse("invalid_doc", `Tab ${tab.id}: ${after.failed}`);
    const accepted = tab.restoredFrom === undefined ? [before] : [before, tab.doc];
    const problem = checkDoc(after.doc, new Set(), accepted);
    if (problem !== undefined) refuse("invalid_doc", `Tab ${tab.id}: ${problem}`);
    const files = fileProblem(tx, after.doc, accepted);
    if (files !== undefined) refuse("file_none", files);
    written.set(tab.id, blockJson(after.doc));
    changed.push({ tab: tab.id, from: row.version, steps: made, doc: after.doc });
  }
  const deleted = extra?.deleted ?? [];
  if (written.size === 0 && deleted.length === 0 && (extra?.renamed?.size ?? 0) === 0)
    return undefined;
  if (written.size > 0) {
    const problem = idProblem(tx, written, deleted);
    if (problem !== undefined) refuse("id_taken", problem);
  }
  const rev = nextRev(tx, caller, now);
  if (rev === undefined)
    return refuse("unavailable", "This document has no settings row; its migrations did not run.");
  for (const id of deleted) {
    const row = stored.get(id);
    if (row === undefined) continue;
    ensureBase(tx, id, row.rev);
    tx.delete(blocks).where(eq(blocks.tab, id)).run();
    tx.update(tabs).set({ deleted: rev, rev }).where(eq(tabs.id, id)).run();
  }
  for (const [id, title] of extra?.renamed ?? [])
    tx.update(tabs).set({ title, rev }).where(eq(tabs.id, id)).run();
  for (const tab of work.values()) {
    if (stored.has(tab.id)) continue;
    const list = written.get(tab.id) ?? [];
    tx.insert(tabs)
      .values({ id: tab.id, title: tab.title, sort: tab.sort, parent: tab.parent, rev, version: 0 })
      .run();
    list.forEach((node, position) =>
      tx
        .insert(blocks)
        .values({
          id: String(node.attrs?.["id"]),
          tab: tab.id,
          position,
          node: JSON.stringify(node),
        })
        .run(),
    );
    ensureBase(tx, tab.id, rev, list);
  }
  const client = serverClient();
  for (const entry of changed) {
    const row = stored.get(entry.tab);
    if (row !== undefined) ensureBase(tx, entry.tab, row.rev);
    appendSteps(tx, { ...entry, rev, client, author: authorOf(caller), at: now.toISOString() });
    registerSuggestions(tx, caller, entry.tab, entry.doc, now);
  }
  const [only] = changed;
  const alone =
    changed.length === 1 &&
    only !== undefined &&
    deleted.length === 0 &&
    [...work.values()].every((tab) => stored.has(tab.id)) &&
    (extra?.renamed?.size ?? 0) === 0;
  return {
    rev,
    ...(alone
      ? {
          post: {
            tab: only.tab,
            version: only.from,
            steps: only.steps.map((step) => step.toJSON()),
            client,
          },
        }
      : {}),
  };
}

/** JSON with every object's keys in order, so the same arguments always read the same. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.keys(value)
      .toSorted()
      .map((key) => [key, canonical((value as Args)[key])]),
  );
}

/** What a call asked, as a short hash: the tool and its arguments but its opId. */
function fingerprintOf(tool: string, args: Args): string {
  const { opId: _, ...rest } = args;
  return blockHash(canonical({ tool, args: rest }) as NodeJson);
}

/**
 * A write's opId, required: the call made before under it answers its first answer, marked as
 * replayed. The same opId on another call is refused, so a reused id never passes for a replay.
 */
function replayed(
  tx: Tx,
  caller: Caller,
  tool: string,
  args: Args,
): { again?: Record<string, unknown>; opId: string; fingerprint: string } {
  const opId = args["opId"];
  if (typeof opId !== "string" || !opIdPattern.test(opId))
    return refuse(
      "bad_request",
      "Every write names itself with opId: 8 to 64 letters, digits, _ or -, new for each call.",
    );
  const fingerprint = fingerprintOf(tool, args);
  const row = tx
    .select()
    .from(agentCalls)
    .where(and(eq(agentCalls.by, authorOf(caller) ?? ""), eq(agentCalls.opId, opId)))
    .get();
  if (row === undefined) return { opId, fingerprint };
  const { fingerprint: stored, ...ack } = JSON.parse(row.ack) as Args;
  if (stored !== fingerprint)
    return refuse(
      "bad_request",
      `opId ${opId} named another call (rev ${row.rev}): send this one under a new opId.`,
      { rev: row.rev },
    );
  return { again: { ...ack, replayed: true }, opId, fingerprint };
}

function remember(
  tx: Tx,
  caller: Caller,
  call: { opId: string; fingerprint: string },
  rev: number,
  ack: Record<string, unknown>,
): void {
  tx.insert(agentCalls)
    .values({
      by: authorOf(caller) ?? "",
      opId: call.opId,
      rev,
      ack: JSON.stringify({ ...ack, fingerprint: call.fingerprint }),
    })
    .run();
}

function answerRequest(
  tx: Tx,
  caller: Caller,
  id: unknown,
  rev: number,
  now: Date,
  state = "done",
  note?: string,
): { id: string; state: string } | undefined {
  if (id === undefined) return undefined;
  if (typeof id !== "string") return refuse("bad_request", "answering names a request id.");
  const row = tx.select().from(requests).where(eq(requests.id, id)).get();
  if (row === undefined || row.by !== authorOf(caller))
    return refuse("request_none", `No request ${id} of yours: list_requests shows the open ones.`);
  if (row.state !== "open")
    return refuse("request_none", `Request ${id} is ${row.state} already: it stays as it was.`, {
      state: row.state,
      answeredRev: row.answeredRev,
    });
  tx.update(requests)
    .set({
      state,
      answeredRev: rev,
      answeredAt: now.toISOString(),
      ...(note === undefined ? {} : { note }),
    })
    .where(and(eq(requests.id, id), eq(requests.state, "open")))
    .run();
  return { id, state };
}

// ---------------------------------------------------------------------------------------------
// edit_doc

/**
 * Makes a call's changes one suggestion, its id the answer: each tab's words as the ops left them,
 * inserted and struck over the tab as it stood. New tabs, and anything but words, are refused.
 */
function suggestTabs(
  tx: Tx,
  caller: Caller,
  changed: Map<string, WorkTab>,
  was: ReadonlyMap<string, Node>,
): string {
  const id = newSuggestionId();
  for (const tab of changed.values()) {
    const before = was.get(tab.id);
    if (before === undefined || tab.restoredFrom !== undefined)
      return refuse("suggest_shape", "A suggestion changes words in tabs that exist.");
    if (before.eq(tab.doc)) continue;
    const made = suggestEdit(before, tab.doc, {
      id,
      mine: minePredicate(tx, caller, suggestionIds(before)),
    });
    if (typeof made === "string") return refuse("suggest_shape", made);
    // Their own earlier suggestions count as theirs, so revising one is not a forbidden change.
    const ids = new Set([...suggestionIds(before), ...suggestionIds(made.doc)]);
    if (!onlySuggests(before, made.doc, minePredicate(tx, caller, ids)))
      return refuse("suggest_shape", shapeRefusal);
    tab.doc = made.doc;
    tab.steps = made.steps;
  }
  return id;
}

/**
 * Refuses a direct edit of words that hold an open suggestion: what the agent read there is not
 * what an editor will decide. The suggestion is decided first.
 */
function keepSuggestions(changed: Map<string, WorkTab>, was: ReadonlyMap<string, Node>): undefined {
  for (const [id, before] of was) {
    const after = changed.get(id)?.doc;
    if (after === undefined || after === before) continue;
    for (const each of suggestionsIn(before)) {
      if (each.block === null) continue;
      const now = locate(after, each.block);
      const then = locate(before, each.block);
      if (now === undefined || then === undefined || !now.node.eq(then.node))
        return refuse(
          "suggestion_pending",
          `Block ${each.block} holds suggestion ${each.id}, still open: decide it with decide_suggestion first, or make your change a suggestion too (suggest: true).`,
          { block: each.block, suggestion: each.id },
        );
    }
  }
  return undefined;
}

/** Accepts, rejects or withdraws one suggestion, as decide_suggestion does. */
export function decideTool(db: Database, caller: Caller, args: Args, now: Date): ToolOutcome {
  const decided = decideSuggestion(db, caller, args["id"], args["decision"], args["version"], now);
  if (decided.ok)
    return {
      ok: true,
      value: { rev: decided.value.rev, tabs: decided.value.tabs },
      rev: decided.value.rev,
      ...(decided.value.post === undefined ? {} : { post: decided.value.post }),
    };
  const code =
    decided.error === "forbidden"
      ? "forbidden"
      : decided.reason === "changed"
        ? "suggestion_changed"
        : decided.reason === "typed_in_deleted"
          ? "typed_in_deleted"
          : decided.reason === "gone"
            ? "suggestion_none"
            : decided.error === "unavailable"
              ? "unavailable"
              : "bad_request";
  return {
    ok: false,
    refusal: refusalOf(
      new Refused(
        code,
        decided.message,
        decided.current === undefined ? undefined : { current: decided.current },
      ),
    ),
  };
}

export function editDoc(db: Database, caller: Caller, args: Args, now: Date, me?: Me): ToolOutcome {
  return attempt(() => {
    canWrite(caller);
    const ops = args["ops"];
    if (!Array.isArray(ops)) return refuse("bad_request", "ops is a list of 1 to 64 ops.");
    const ifRev = args["ifRev"];
    if (ifRev !== undefined && (typeof ifRev !== "number" || !Number.isInteger(ifRev)))
      return refuse("bad_request", "ifRev is a rev.");
    if (args["tab"] !== undefined && typeof args["tab"] !== "string")
      return refuse("bad_request", "tab is a tab id.");
    if (args["suggest"] !== undefined && typeof args["suggest"] !== "boolean")
      return refuse("bad_request", "suggest is true or false.");
    // Someone who may only suggest always does.
    const suggesting = args["suggest"] === true || suggestsOnly(caller);
    return db.transaction((tx) => {
      const call = replayed(tx, caller, "edit_doc", args);
      if (call.again !== undefined) return { ok: true as const, value: call.again };
      const head = headForWrite(tx);
      if (!head.ok) return refuse("unavailable", head.message);
      const rows = liveTabs(tx);
      const work: WorkTab[] = rows.map((row) => ({
        id: row.id,
        title: row.title,
        sort: row.sort,
        parent: row.parent,
        doc: docOf(currentBlocks(tx, row.id)),
      }));
      // The tabs as they stood, before the ops change their work copies.
      const stood = new Map(work.map((tab) => [tab.id, tab.doc]));
      const history = historyOf(
        tx,
        caller,
        head.value.rev,
        rows,
        new Map(work.map((tab) => [tab.id, tab.doc])),
      );
      const outcome = runOps(work, ops, {
        ...(typeof args["tab"] === "string" ? { tab: args["tab"] } : {}),
        ...(typeof ifRev === "number" ? { ifRev } : {}),
        history,
        ...(me === undefined ? {} : { me }),
      });
      for (const tab of outcome.tabs.values()) tab.doc = withFileFacts(tx, tab.doc);
      const suggestion = suggesting
        ? suggestTabs(tx, caller, outcome.tabs, stood)
        : keepSuggestions(outcome.tabs, stood);
      const made = commit(tx, caller, now, outcome.tabs, rows);
      const rev = made?.rev ?? head.value.rev;
      const request = answerRequest(tx, caller, args["answering"], rev, now);
      const touched = new Set(outcome.acks.map((ack) => ack.tab));
      const ack = {
        rev,
        ...(made === undefined ? { unchanged: true } : {}),
        // A suggestion changed what the ops wrote: outline each block as it now stands.
        ops:
          suggestion === undefined
            ? outcome.acks
            : outcome.acks.map((each) => ({
                ...each,
                wrote: each.wrote.map((block) => {
                  const doc = outcome.tabs.get(each.tab)?.doc;
                  const found = doc === undefined ? undefined : locate(doc, block.id);
                  return found === undefined ? block : outlineOf(found.node);
                }),
              })),
        pending: [...touched].flatMap((tab) => {
          const doc = outcome.tabs.get(tab)?.doc;
          return doc === undefined ? [] : pendingOf(doc).map((each) => ({ tab, ...each }));
        }),
        ...(request === undefined ? {} : { answered: request.id }),
        ...(suggestion === undefined || made === undefined ? {} : { suggestion }),
      };
      remember(tx, caller, call, rev, ack);
      return {
        ok: true as const,
        value: ack,
        ...(made === undefined ? {} : { rev: made.rev }),
        ...(made?.post === undefined ? {} : { post: made.post }),
        ...(request === undefined ? {} : { request }),
      };
    });
  });
}

// ---------------------------------------------------------------------------------------------
// create_doc

export function createDoc(
  db: Database,
  caller: Caller,
  args: Args,
  now: Date,
  me?: Me,
): ToolOutcome {
  return attempt(() => {
    canWrite(caller);
    if (suggestsOnly(caller)) return refuse("forbidden", suggestOnlyMessage);
    const title = args["title"];
    if (typeof title !== "string" || title.trim() === "" || title.length > maxTitle)
      return refuse("bad_request", `title is the document's name, 1 to ${maxTitle} characters.`);
    const template = args["template"] ?? "blank";
    if (!isTemplate(template))
      return refuse("bad_request", `template is one of ${templateNames.join(", ")}.`);
    const markdown = args["markdown"];
    if (markdown !== undefined && typeof markdown !== "string")
      return refuse("bad_request", "markdown is a string.");
    const skeleton =
      markdown === undefined
        ? templates[template](title.trim())
        : { markdown, blocks: args["blocks"] };
    const blocksOf = () =>
      sourceBlocks(
        readSource(
          { as: "markdown", content: skeleton.markdown, blocks: skeleton.blocks },
          "markdown",
        ),
        me,
      );
    return db.transaction((tx) => {
      const call = replayed(tx, caller, "create_doc", args);
      if (call.again !== undefined) return { ok: true as const, value: call.again };
      const head = headForWrite(tx);
      if (!head.ok) return refuse("unavailable", head.message);
      const rows = liveTabs(tx);
      const asPublished = head.value.rev <= 1;
      const content = blocksOf();
      const doc = withFileFacts(tx, docOf(content.map((node) => node.toJSON() as NodeJson)));
      let tabId: string;
      let made: { rev: number; post?: StepPost } | undefined;
      if (asPublished && args["newTab"] !== true) {
        // The document is still the template's starting content: the skeleton takes its first tab,
        // under the title, and the starting content's other tabs go (their history stays).
        const [first, ...rest] = rows;
        if (first === undefined) return refuse("unavailable", "This document has no tab.");
        tabId = first.id;
        const work = new Map([
          [first.id, { id: first.id, title: title.trim(), sort: first.sort, parent: null, doc }],
        ]);
        made = commit(tx, caller, now, work, rows, {
          deleted: rest.map((row) => row.id),
          renamed: new Map([[first.id, title.trim()]]),
        });
        if (first.parent !== null)
          tx.update(tabs).set({ parent: null }).where(eq(tabs.id, first.id)).run();
      } else if (args["newTab"] === true) {
        const top = rows
          .filter((row) => row.parent === null)
          .map((row) => row.sort)
          .toSorted();
        tabId = `t${crypto.randomUUID().replaceAll("-", "").slice(0, 10)}`;
        made = commit(
          tx,
          caller,
          now,
          new Map([
            [
              tabId,
              {
                id: tabId,
                title: title.trim(),
                sort: sortKeyBetween(top.at(-1) ?? null, null),
                parent: null,
                doc,
              },
            ],
          ]),
          rows,
        );
      } else
        return refuse(
          "exists",
          `This document already holds writing (rev ${head.value.rev}): edit it with edit_doc, or send newTab: true to start this skeleton in a tab of its own.`,
          { rev: head.value.rev, tabs: rows.map(({ id, title: name }) => ({ id, title: name })) },
        );
      const rev = made?.rev ?? head.value.rev;
      const ack = {
        rev,
        tab: { id: tabId, title: title.trim() },
        blocks: content.map(outlineOf),
        pending: pendingOf(doc),
      };
      remember(tx, caller, call, rev, ack);
      return { ok: true as const, value: ack, ...(made === undefined ? {} : { rev: made.rev }) };
    });
  });
}

// ---------------------------------------------------------------------------------------------
// read_doc

type TabSummary = { id: string; title: string; parent: string | null };

/** Every instructions block in the document, in reading order: an agent reads these first. */
function instructionsOf(
  tx: Tx,
  rows: readonly TabRow[],
): { tab: string; id: string; markdown: string }[] {
  const out: { tab: string; id: string; markdown: string }[] = [];
  for (const row of rows)
    docOf(currentBlocks(tx, row.id)).descendants((node) => {
      if (node.type.name === "instructions") {
        out.push({
          tab: row.id,
          id: String(node.attrs["id"]),
          markdown: String(viewOf(node, "markdown")["markdown"]),
        });
        return false;
      }
      return !node.isTextblock;
    });
  return out;
}

export function readDocTool(db: Database, caller: Caller, args: Args): ToolOutcome {
  return attempt(() => {
    canRead(caller);
    const kind = args["kind"] ?? "outline";
    if (kind !== "outline" && kind !== "view" && kind !== "search")
      return refuse("bad_request", "kind is outline, view or search.");
    if (args["sinceRev"] !== undefined) return sinceRead(db, caller, args["sinceRev"]);
    if (args["atRev"] !== undefined) return atRead(db, caller, args);
    return db.transaction((tx) => {
      const rows = liveTabs(tx);
      const rev = headRev(tx);
      const summaries: TabSummary[] = rows.map(({ id, title, parent }) => ({ id, title, parent }));
      const tabArg = args["tab"];
      if (tabArg !== undefined && typeof tabArg !== "string")
        return refuse("bad_request", "tab is a tab id.");
      if (kind === "search")
        return { ok: true as const, value: { rev, ...search(tx, rows, args) } };
      const row = tabArg === undefined ? rows[0] : rows.find((each) => each.id === tabArg);
      if (row === undefined)
        return refuse("tab_none", `There is no tab ${String(tabArg)}.`, { tabs: summaries });
      const doc = docOf(currentBlocks(tx, row.id));
      if (kind === "view")
        return { ok: true as const, value: { rev, tab: row.id, ...view(doc, args) } };
      const after = args["after"];
      let start = 0;
      if (after !== undefined) {
        const index = blockJson(doc).findIndex((node) => node.attrs?.["id"] === after);
        if (index === -1)
          return refuse(
            "block_gone",
            `No top-level block ${String(after)} in tab ${row.id}: read from the start.`,
          );
        start = index + 1;
      }
      const all: OutlineBlock[] = [];
      doc.forEach((node) => all.push(outlineOf(node)));
      const page = all.slice(start, start + outlinePage);
      const complete = start + outlinePage >= all.length;
      return {
        ok: true as const,
        value: {
          rev,
          tab: { id: row.id, title: row.title, rev: row.rev },
          tabs: summaries,
          instructions: instructionsOf(tx, rows),
          suggestions: suggestionsOf(tx, rows, row.id, doc),
          blocks: page,
          complete,
          ...(complete ? {} : { next: { after: page.at(-1)?.id } }),
        },
      };
    });
  });
}

/**
 * A tab's open suggestions, each with who made it, its words in this tab, and `parts`: its words in
 * every tab that holds them, titled. Its version fingerprints those parts, and decide_suggestion
 * names it, so an agent reads every tab a decision changes before making it.
 */
function suggestionsOf(
  tx: Tx,
  rows: readonly { id: string; title: string }[],
  tab: string,
  doc: Node,
): Record<string, unknown>[] {
  const found = suggestionsIn(doc);
  if (found.length === 0) return [];
  const authors = new Map(
    tx
      .select({ id: suggestions.id, author: suggestions.author })
      .from(suggestions)
      .where(
        inArray(
          suggestions.id,
          found.map((each) => each.id),
        ),
      )
      .all()
      .map((row) => [row.id, row.author]),
  );
  const docs = rows.map((row) =>
    row.id === tab
      ? ([row.id, doc] as const)
      : ([row.id, docOf(currentBlocks(tx, row.id))] as const),
  );
  const titles = new Map(rows.map((row) => [row.id, row.title]));
  return found.map(({ id, block, inserted, deleted }) => ({
    id,
    block,
    inserted,
    deleted,
    author: authors.get(id) ?? null,
    parts: suggestionParts(docs, id).map(({ tab: part, ...words }) => ({
      tab: part,
      title: titles.get(part) ?? "",
      ...words,
    })),
    version: suggestionVersion(docs, id),
  }));
}

function headRev(tx: Tx): number {
  return (
    tx.select({ rev: document.rev }).from(document).where(eq(document.key, "doc")).get()?.rev ?? 0
  );
}

function view(doc: Node, args: Args): Record<string, unknown> {
  const as = args["as"] ?? "markdown";
  if (as !== "markdown" && as !== "blocks")
    return refuse("bad_request", "as is markdown or blocks.");
  const ids = args["ids"] ?? (args["parentId"] === undefined ? undefined : [args["parentId"]]);
  if (
    !Array.isArray(ids) ||
    ids.length === 0 ||
    ids.length > outlinePage ||
    ids.some((id) => typeof id !== "string")
  )
    return refuse("bad_request", `A view names ids: 1 to ${outlinePage} block ids, or parentId.`);
  return {
    blocks: ids.map((id: string) => {
      const found = locate(doc, id);
      return found === undefined ? { id, gone: true } : viewOf(found.node, as);
    }),
  };
}

function search(tx: Tx, rows: readonly TabRow[], args: Args): Record<string, unknown> {
  const text = args["text"];
  if (typeof text !== "string" || text === "") return refuse("bad_request", "A search names text.");
  const within =
    typeof args["tab"] === "string" ? rows.filter((row) => row.id === args["tab"]) : rows;
  const hits: Record<string, unknown>[] = [];
  let total = 0;
  for (const row of within) {
    const doc = docOf(currentBlocks(tx, row.id));
    for (const match of findText(doc, text, { caseSensitive: args["caseSensitive"] === true })) {
      total++;
      if (hits.length >= maxHits) continue;
      const block = doc.nodeAt(match.pos);
      const words =
        block === null ? "" : block.type.name === "code_block" ? block.textContent : textOf(block);
      hits.push({
        tab: row.id,
        block: match.block,
        top: topAt(doc, match.pos),
        start: match.from,
        end: match.to,
        text: `${match.from > 40 ? "…" : ""}${words.slice(Math.max(0, match.from - 40), match.to + 40)}${match.to + 40 < words.length ? "…" : ""}`,
      });
    }
  }
  return { hits, total, complete: total <= maxHits };
}

function sinceRead(db: Database, caller: Caller, since: unknown): ToolOutcome {
  if (typeof since !== "number" || !Number.isInteger(since) || since < 0)
    return refuse("bad_request", "sinceRev is a rev.");
  const delta = deltaSince(db, caller, since);
  if (!delta.ok)
    return refuse(delta.error === "forbidden" ? "forbidden" : "bad_request", delta.message);
  return {
    ok: true,
    value: {
      rev: delta.value.rev,
      since,
      tabs: delta.value.tabs.map((tab) => ({
        id: tab.id,
        title: tab.title,
        whole: tab.whole,
        changed: tab.blocks.map((block) => ({
          position: block.position,
          ...outlineOf(docOf([block.node]).child(0)),
        })),
        removed: tab.removed,
        order: tab.order,
      })),
      deletedTabs: delta.value.deletedTabs,
    },
  };
}

function atRead(db: Database, caller: Caller, args: Args): ToolOutcome {
  const at = args["atRev"];
  if (typeof at !== "number" || !Number.isInteger(at))
    return refuse("bad_request", "atRev is a rev.");
  const tab = typeof args["tab"] === "string" ? args["tab"] : undefined;
  const read = readAt(db, caller, at, tab);
  if (!read.ok)
    return refuse(read.error === "forbidden" ? "forbidden" : "bad_request", read.message);
  const latest = db.transaction((tx) => headRev(tx));
  return {
    ok: true,
    value: {
      rev: at,
      latest,
      tabs: read.value.tabs.map((each) => ({
        id: each.id,
        title: each.title,
        blocks: each.blocks.map((block) => outlineOf(docOf([block.node]).child(0))),
      })),
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Requests from the page

export type RequestRow = typeof requests.$inferSelect;

export const requestKinds = ["write", "edit"] as const;
export const maxRequestText = 2000;

/** A request as the person's own page and agent read it. */
export function requestJson(row: RequestRow): Record<string, unknown> {
  return {
    id: row.id,
    kind: row.kind,
    text: row.text,
    ...(row.preset === null ? {} : { preset: row.preset }),
    tab: row.tab,
    block: row.block,
    ...(row.quote === null ? {} : { quote: row.quote, start: row.start, end: row.end }),
    context: JSON.parse(row.context) as unknown,
    rev: row.rev,
    at: row.at,
    state: row.state,
    ...(row.note === null ? {} : { note: row.note }),
    ...(row.answeredRev === null
      ? {}
      : { answeredRev: row.answeredRev, answeredAt: row.answeredAt }),
  };
}

/** Stores what the person asked their agent from the page. */
export function addRequest(db: Database, caller: Caller, body: unknown, now: Date): ToolOutcome {
  return attempt(() => {
    // Requests are kept by actor id, so whoever signs in asks for the agents that act as them; an
    // actor with a token and no Access sign-in reads as an agent and may ask too (a local host).
    if (caller.kind === "anonymous")
      return refuse("forbidden", "Sign in to ask your agent: a share link's visitor has none.");
    canWrite(caller);
    const value = typeof body === "object" && body !== null ? (body as Args) : {};
    const { kind, text, preset, tab, block, quote, start, end, context } = value;
    if (!(requestKinds as readonly unknown[]).includes(kind))
      return refuse("bad_request", "kind is write or edit.");
    if (typeof text !== "string" || text.trim() === "" || text.length > maxRequestText)
      return refuse("bad_request", `text is what you ask, 1 to ${maxRequestText} characters.`);
    if (preset !== undefined && (typeof preset !== "string" || !/^[a-z-]{1,32}$/.test(preset)))
      return refuse("bad_request", "preset is a preset's name.");
    if (typeof tab !== "string" || typeof block !== "string")
      return refuse("bad_request", "Name the tab and the block.");
    if (
      kind === "edit" &&
      (typeof quote !== "string" ||
        quote.length > 20_000 ||
        typeof start !== "number" ||
        typeof end !== "number")
    )
      return refuse(
        "bad_request",
        "An edit request carries the quoted words and their start and end in the block.",
      );
    const contextText = JSON.stringify(context ?? {});
    if (contextText.length > 8_000)
      return refuse("too_large", "context is at most 8,000 characters of JSON.");
    const id = `r${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`;
    const row = db.transaction((tx) => {
      const values = {
        id,
        by: caller.id,
        kind: kind as string,
        text: text.trim(),
        preset: (preset as string | undefined) ?? null,
        tab,
        block,
        quote: kind === "edit" ? (quote as string) : null,
        start: kind === "edit" ? (start as number) : null,
        end: kind === "edit" ? (end as number) : null,
        context: contextText,
        rev: headRev(tx),
        at: now.toISOString(),
        state: "open",
        note: null,
        answeredRev: null,
        answeredAt: null,
      };
      tx.insert(requests).values(values).run();
      return values;
    });
    return { ok: true, value: requestJson(row), request: { id, state: "open" } };
  });
}

/** The caller's own requests: the open ones, then the last 20 closed. */
export function listRequests(db: Database, caller: Caller, args: Args): ToolOutcome {
  return attempt(() => {
    canRead(caller);
    if (caller.kind === "anonymous") return { ok: true, value: { requests: [] } };
    const state = args["state"] ?? "open";
    if (state !== "open" && state !== "all") return refuse("bad_request", "state is open or all.");
    return db.transaction((tx) => {
      const mine = tx
        .select()
        .from(requests)
        .where(eq(requests.by, caller.id))
        .orderBy(desc(requests.at))
        .all();
      const open = mine.filter((row) => row.state === "open");
      const shown =
        state === "open"
          ? open
          : [...open, ...mine.filter((row) => row.state !== "open").slice(0, 20)];
      const docs = new Map<string, Node>();
      const blockNow = (row: RequestRow) => {
        if (!docs.has(row.tab)) docs.set(row.tab, docOf(currentBlocks(tx, row.tab)));
        const found = locate(docs.get(row.tab) as Node, row.block);
        return found === undefined ? null : outlineOf(found.node);
      };
      return {
        ok: true as const,
        value: {
          rev: headRev(tx),
          requests: shown.map((row) => ({
            ...requestJson(row),
            ...(row.state === "open" ? { now: blockNow(row) } : {}),
          })),
        },
      };
    });
  });
}

export function closeRequest(db: Database, caller: Caller, args: Args, now: Date): ToolOutcome {
  return attempt(() => {
    canWrite(caller);
    const state = args["state"] ?? "done";
    if (state !== "done" && state !== "declined")
      return refuse("bad_request", "state is done or declined.");
    const note = args["note"];
    if (note !== undefined && (typeof note !== "string" || note.length > 500))
      return refuse("bad_request", "note is at most 500 characters.");
    return db.transaction((tx) => {
      const request = answerRequest(
        tx,
        caller,
        args["id"],
        headRev(tx),
        now,
        state,
        note as string | undefined,
      );
      if (request === undefined) return refuse("bad_request", "Name the request: id.");
      return { ok: true as const, value: { id: request.id, state }, request };
    });
  });
}
