// The document's rules over its tables: one read, and two writes that both end in the step log
// (src/log.ts). A tab's blocks change by ProseMirror steps posted against the tab's version
// (acceptSteps), the way prosemirror-collab sends them: the server is the authority, a step made on
// an older version is refused, and the sender rebases and sends again. Everything else, and an
// agent's whole-tab content, is a list of changes (applyChanges) whose content becomes steps too.
// Each accepted write moves the document's rev by one; stepsSince is how a page catches up.
import { and, asc, eq, gt, inArray, isNull, lte } from "drizzle-orm";
import type { Step } from "prosemirror-transform";
import { maxStepJson, replaceSteps } from "./doc/diff";
import {
  blockHash,
  blockJson,
  checkDoc,
  checkTree,
  currentVersion,
  defaultSettings,
  type Document,
  isFont,
  isLang,
  isTabId,
  maxChanges,
  maxStepBytes,
  type NodeJson,
  type Read,
  readBlocks,
  readDocument,
  readTabMeta,
  type Settings,
  type TabMeta,
} from "./doc/document";
import {
  appendSteps,
  applySteps,
  currentBlocks,
  docOf,
  ensureBase,
  fileProblem,
  idProblem,
  parseStep,
  type Tx,
  writeBlocks,
} from "./log";
import { blocks, type Database, document, steps, tabs, writes } from "./schema";
import { newSuggestionId, onlySuggests, suggestEdit, suggestionIds } from "./doc/suggest";
import {
  minePredicate,
  registerSuggestions,
  suggestionProblem,
  suggestOnlyMessage,
  suggestsOnly,
} from "./suggestions";

export type { Database };

/**
 * The live channel the server publishes on after a write: the accepted steps when they fit in one
 * event (LiveEvent), else `{rev}` alone, a wake-up to catch up with stepsSince.
 */
export const channel = "doc";

/** Who is asking, as @bricole/sdk/server's viewer gives it. A share link's visitor has no id. */
export type Caller =
  | { readonly kind: "anonymous"; can(action: string): boolean }
  | { readonly kind: "person" | "agent"; readonly id: string; can(action: string): boolean };

export type Refusal = {
  error: "invalid-request" | "forbidden" | "conflict" | "too-large" | "unavailable";
  message: string;
};
export type Outcome<T> = { ok: true; value: T } | ({ ok: false } & Refusal);

export const invalid = (message: string): { ok: false } & Refusal => ({
  ok: false,
  error: "invalid-request",
  message,
});

/** A block as a read answers it: its node JSON and its content hash. */
export type BlockRead = { h: string; node: NodeJson };
export type TabRead = TabMeta & { rev: number; version: number; blocks: BlockRead[] };
/** The document as GET /api/doc answers it: the current shape, the rev, and nobody's act_ ID. */
export type DocumentRead = Omit<Document, "tabs"> & { rev: number; tabs: TabRead[] };

type Head = typeof document.$inferSelect;
type TabRow = typeof tabs.$inferSelect;

/** The stored rows as the shape they were written in, read by readDocument into the current one. */
function storedDocument(tx: Tx, head: Head, tabRows: readonly TabRow[]): Read<Document> {
  const byTab = new Map<string, unknown[]>();
  for (const tab of tabRows) byTab.set(tab.id, []);
  for (const row of tx.select().from(blocks).orderBy(blocks.tab, blocks.position).all()) {
    let node: unknown;
    try {
      node = JSON.parse(row.node);
    } catch {
      return { ok: false, message: `Block ${row.id} is not JSON.` };
    }
    byTab.get(row.tab)?.push(node);
  }
  return readDocument({
    v: head.v,
    lang: head.lang,
    textFont: head.textFont,
    headingFont: head.headingFont,
    wide: head.wide,
    tabs: tabRows.map((tab) => ({ ...tab, blocks: byTab.get(tab.id) ?? [] })),
  });
}

/**
 * The document's head, when this release may write it. A document in a newer shape than this
 * release knows (written before a rollback) is refused until a release that reads it is back; one
 * in an older shape is upgraded whole, every tab's blocks, before its `v` moves. Only this moves
 * `v`, and it moves the settings and tab titles, order and parents too, as the upgrade answers
 * them. Snapshots and logged steps keep the shape they were written in, which each row names (`v`):
 * an upgrade that changes a node's JSON also gives the log a reader.
 */
export function headForWrite(tx: Tx): Outcome<Head> {
  const head = tx.select().from(document).where(eq(document.key, "doc")).get();
  if (head === undefined) return noHead();
  if (head.v > currentVersion)
    return {
      ok: false,
      error: "unavailable",
      message: `This document was written in shape v${head.v}, newer than this release writes (v${currentVersion}). Publish the newer release.`,
    };
  if (head.v < currentVersion) {
    const read = storedDocument(tx, head, tx.select().from(tabs).where(isNull(tabs.deleted)).all());
    if (!read.ok)
      return {
        ok: false,
        error: "unavailable",
        message: `The stored document does not upgrade: ${read.message}`,
      };
    const { lang, textFont, headingFont, wide } = read.value;
    for (const tab of read.value.tabs) {
      tx.update(tabs)
        .set({ title: tab.title, sort: tab.sort, parent: tab.parent })
        .where(eq(tabs.id, tab.id))
        .run();
      writeBlocks(tx, tab.id, tab.blocks);
    }
    const upgraded = { v: currentVersion, lang, textFont, headingFont, wide };
    tx.update(document).set(upgraded).where(eq(document.key, "doc")).run();
    return { ok: true, value: { ...head, ...upgraded } };
  }
  return { ok: true, value: head };
}

/** The whole document, for anyone holding data.read. Stored rows pass through readDocument. */
export function readDoc(db: Database, caller: Caller): Outcome<DocumentRead> {
  if (!caller.can("data.read"))
    return {
      ok: false,
      error: "forbidden",
      message: "Your access does not include reading this document.",
    };
  const head = db.select().from(document).where(eq(document.key, "doc")).get();
  if (head === undefined)
    return {
      ok: false,
      error: "unavailable",
      message: "This document has no settings row; its migrations did not run.",
    };
  const tabRows = db.select().from(tabs).where(isNull(tabs.deleted)).all();
  const read = storedDocument(db, head, tabRows);
  if (!read.ok)
    return {
      ok: false,
      error: "unavailable",
      message: `The stored document does not read: ${read.message}`,
    };
  const rows = new Map(tabRows.map((tab) => [tab.id, tab]));
  return {
    ok: true,
    value: {
      ...read.value,
      rev: head.rev,
      tabs: read.value.tabs.map(({ blocks: list, ...tab }) => ({
        ...tab,
        rev: rows.get(tab.id)?.rev ?? head.rev,
        version: rows.get(tab.id)?.version ?? 0,
        blocks: list.map((node) => ({ h: blockHash(node), node })),
      })),
    },
  };
}

/** One change in a write. A new tab needs a title, a sort key and a `content` change. */
export type Change =
  | { op: "settings"; lang?: string; textFont?: string; headingFont?: string; wide?: boolean }
  | { op: "tab"; id: string; title?: string; sort?: string; parent?: string | null }
  | { op: "deleteTab"; id: string }
  | { op: "content"; tab: string; blocks: NodeJson[] };

/**
 * A list of changes, all or nothing. Tab and settings changes set what they name. Content for a
 * new tab creates it. Content for a tab that exists replaces its blocks, as steps on the tab as it
 * is, only when the write names the `rev` it was read at and the tab has not changed since:
 * otherwise, and without a `rev`, the write is refused as a conflict.
 *
 * A write may carry an `id` of its sender's choosing. Once a write with that id is committed, the
 * same id again is that write posted again (its answer was lost) and changes nothing at all, even
 * a rename or creation another write has changed since; the answer is the rev it made, with
 * `replayed`. A write without an id is never taken for a replay: a sender that retries sends one.
 */
export type Write = { id?: string; rev?: number; changes: Change[] };

/** What an accepted write answers. */
export type Written = { rev: number; replayed?: true };

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** A write's body, checked for form; applyChanges checks it against the document. */
export function parseWrite(body: unknown): Outcome<Write> {
  const value = record(body);
  if (value === undefined) return invalid("Send {rev, changes}.");
  const { id: writeId, rev, changes } = value;
  if (writeId !== undefined && (typeof writeId !== "string" || !clientPattern.test(writeId)))
    return invalid("id names the write: 8 to 64 letters, digits, _ or -.");
  if (rev !== undefined && (typeof rev !== "number" || !Number.isInteger(rev) || rev < 0))
    return invalid("rev is the document rev your edit was made against, as a read answered it.");
  if (!Array.isArray(changes) || changes.length === 0 || changes.length > maxChanges)
    return invalid(`changes is a list of 1 to ${maxChanges} changes.`);
  const out: Change[] = [];
  for (const item of changes) {
    const change = record(item);
    switch (change?.["op"]) {
      case "settings": {
        const { lang, textFont, headingFont, wide } = change;
        if (lang !== undefined && !isLang(lang))
          return invalid("lang is a language tag such as en or fr-CA.");
        if (
          (textFont !== undefined && !isFont(textFont)) ||
          (headingFont !== undefined && !isFont(headingFont))
        )
          return invalid("That font is not one this document offers.");
        if (wide !== undefined && typeof wide !== "boolean")
          return invalid("wide is true or false.");
        out.push({
          op: "settings",
          ...(lang === undefined ? {} : { lang }),
          ...(textFont === undefined ? {} : { textFont }),
          ...(headingFont === undefined ? {} : { headingFont }),
          ...(wide === undefined ? {} : { wide }),
        });
        break;
      }
      case "tab": {
        const { id, title, sort, parent } = change;
        if (!isTabId(id)) return invalid("A tab id is 1 to 40 letters, digits, _ or -.");
        out.push({
          op: "tab",
          id,
          ...(typeof title === "string" ? { title } : {}),
          ...(typeof sort === "string" ? { sort } : {}),
          ...(parent === null || typeof parent === "string" ? { parent } : {}),
        });
        break;
      }
      case "deleteTab":
        if (!isTabId(change["id"])) return invalid("deleteTab names a tab id.");
        out.push({ op: "deleteTab", id: change["id"] });
        break;
      case "content":
        if (!isTabId(change["tab"]) || !Array.isArray(change["blocks"]))
          return invalid('content is {op: "content", tab, blocks}.');
        out.push({ op: "content", tab: change["tab"], blocks: change["blocks"] as NodeJson[] });
        break;
      default:
        return invalid("Each change's op is settings, tab, deleteTab or content.");
    }
  }
  return {
    ok: true,
    value: {
      ...(writeId === undefined ? {} : { id: writeId }),
      ...(rev === undefined ? {} : { rev }),
      changes: out,
    },
  };
}

export const forbidden = (): { ok: false } & Refusal => ({
  ok: false,
  error: "forbidden",
  message: "Your access lets you read this document, not edit it.",
});
export const noHead = (): { ok: false } & Refusal => ({
  ok: false,
  error: "unavailable",
  message: "This document has no settings row; its migrations did not run.",
});

/** Moves the document to its next rev for a write by `caller`, and answers that rev. */
export function nextRev(
  tx: Tx,
  caller: Caller,
  now: Date,
  settings?: Settings,
): number | undefined {
  const head = tx.select().from(document).where(eq(document.key, "doc")).get();
  if (head === undefined) return undefined;
  const rev = head.rev + 1;
  tx.update(document)
    .set({
      rev,
      ...settings,
      updatedBy: authorOf(caller),
      updatedAt: now.toISOString(),
    })
    .where(eq(document.key, "doc"))
    .run();
  return rev;
}

export const authorOf = (caller: Caller): string | null =>
  caller.kind === "anonymous" ? null : caller.id;

/** The client name a server-made step carries: no page ever picks one starting with "server-". */
export const serverClient = () => `server-${crypto.randomUUID()}`;

/**
 * Applies a write, all or nothing: any change that does not hold refuses the whole write. Content
 * for an existing tab becomes the smallest steps from its blocks now, appended to its log; a new
 * tab's content is its version 0. Answers the new rev, or, for a write whose id is already
 * committed, that write's rev with `replayed`.
 */
export function applyChanges(
  db: Database,
  caller: Caller,
  write: Write,
  now: Date,
): Outcome<Written> {
  if (!caller.can("data.write")) return forbidden();
  // Someone who may only suggest changes words, never settings or tabs.
  if (suggestsOnly(caller) && write.changes.some((change) => change.op !== "content"))
    return { ok: false, error: "forbidden", message: suggestOnlyMessage };
  return db.transaction((tx) => {
    // The same write again: it landed, its answer was lost. Nothing in it applies a second time,
    // not even a rename a later write has changed since, or a creation of a tab deleted since.
    if (write.id !== undefined) {
      const done = tx.select().from(writes).where(eq(writes.id, write.id)).get();
      if (done !== undefined)
        return { ok: true as const, value: { rev: done.rev, replayed: true } };
    }
    const writable = headForWrite(tx);
    if (!writable.ok) return writable;
    const head = writable.value;
    if (write.rev !== undefined && write.rev > head.rev)
      return invalid(`rev is at most ${head.rev}, the document's rev now.`);
    const settings: Settings = {
      lang: head.lang,
      textFont: isFont(head.textFont) ? head.textFont : defaultSettings.textFont,
      headingFont: isFont(head.headingFont) ? head.headingFont : defaultSettings.headingFont,
      wide: head.wide,
    };
    const all = tx.select().from(tabs).all();
    const stored = new Map(all.filter((tab) => tab.deleted === null).map((tab) => [tab.id, tab]));
    const retired = new Set(all.filter((tab) => tab.deleted !== null).map((tab) => tab.id));
    const meta = new Map<string, TabMeta>(
      [...stored.values()].map(({ id, title, sort, parent }) => [id, { id, title, sort, parent }]),
    );
    const touched = new Set<string>();
    const content = new Map<string, NodeJson[]>();
    const deleted = new Set<string>();
    for (const change of write.changes) {
      switch (change.op) {
        case "settings":
          if (change.lang !== undefined) settings.lang = change.lang;
          if (change.textFont !== undefined && isFont(change.textFont))
            settings.textFont = change.textFont;
          if (change.headingFont !== undefined && isFont(change.headingFont))
            settings.headingFont = change.headingFont;
          if (change.wide !== undefined) settings.wide = change.wide;
          break;
        case "tab": {
          const before = meta.get(change.id);
          if (deleted.has(change.id)) return invalid(`Tab ${change.id} was deleted in this write.`);
          if (retired.has(change.id))
            return invalid(`Tab ${change.id} was deleted; a new tab takes a new id.`);
          const next = readTabMeta({
            id: change.id,
            title: change.title ?? before?.title,
            sort: change.sort ?? before?.sort,
            parent: change.parent === undefined ? (before?.parent ?? null) : change.parent,
          });
          if (!next.ok) return invalid(next.message);
          meta.set(change.id, next.value);
          touched.add(change.id);
          break;
        }
        case "deleteTab": {
          // Deleting a tab already deleted, by a retry or another page, is done already.
          if (retired.has(change.id)) break;
          if (!meta.has(change.id)) return invalid(`There is no tab ${change.id}.`);
          meta.delete(change.id);
          content.delete(change.id);
          deleted.add(change.id);
          // Its sub-tabs stay, at the top level.
          for (const tab of meta.values())
            if (tab.parent === change.id) {
              meta.set(tab.id, { ...tab, parent: null });
              touched.add(tab.id);
            }
          break;
        }
        case "content": {
          if (!meta.has(change.tab)) return invalid(`There is no tab ${change.tab}.`);
          const row = stored.get(change.tab);
          // Content for a tab that exists replaces it, so it names the rev it was made on. A
          // creation posted again is recognized by the write's id, never by its tab existing.
          if (row !== undefined && write.rev === undefined)
            return {
              ok: false,
              error: "conflict",
              message: `Tab ${change.tab} exists: content for it names the rev you read the document at.`,
            };
          if (row !== undefined && write.rev !== undefined && row.rev > write.rev)
            return {
              ok: false,
              error: "conflict",
              message: `Tab ${change.tab} changed at rev ${row.rev}, after the rev ${write.rev} this content was made on. Read it again and rewrite it.`,
            };
          content.set(change.tab, change.blocks);
          touched.add(change.tab);
          break;
        }
      }
    }
    if (meta.size === 0) return invalid("A document keeps at least one tab.");
    const tree = checkTree([...meta.values()]);
    if (tree !== undefined) return invalid(tree);
    for (const id of meta.keys())
      if (!stored.has(id) && !content.has(id))
        return invalid(`The new tab ${id} needs its content in the same write.`);

    const checked = new Map<string, NodeJson[]>();
    // One write by someone who may only suggest is one suggestion, whatever tabs it changes.
    const suggestion = newSuggestionId();
    for (const [tab, list] of content) {
      const accepted = stored.has(tab) ? [docOf(currentBlocks(tx, tab))] : [];
      const read = readBlocks(list, new Set(), accepted);
      if (!read.ok) return invalid(`Tab ${tab}: ${read.message}`);
      let doc = read.value;
      if (suggestsOnly(caller)) {
        const [before] = accepted;
        if (before === undefined)
          return { ok: false, error: "forbidden", message: suggestOnlyMessage };
        const made = suggestEdit(before, doc, {
          id: suggestion,
          mine: minePredicate(tx, caller, suggestionIds(before)),
        });
        if (typeof made === "string") return { ok: false, error: "forbidden", message: made };
        // Their own earlier suggestions count as theirs, so revising one is not a forbidden change.
        const ids = new Set([...suggestionIds(before), ...suggestionIds(made.doc)]);
        if (!onlySuggests(before, made.doc, minePredicate(tx, caller, ids)))
          return { ok: false, error: "forbidden", message: suggestOnlyMessage };
        doc = made.doc;
      }
      const files = fileProblem(tx, doc, accepted);
      if (files !== undefined) return invalid(`Tab ${tab}: ${files}`);
      checked.set(tab, blockJson(doc));
    }
    if (checked.size > 0) {
      const problem = idProblem(tx, checked, [...deleted]);
      if (problem !== undefined) return invalid(problem);
    }

    const rev = nextRev(tx, caller, now, settings);
    if (rev === undefined) return noHead();
    for (const id of deleted) {
      const row = stored.get(id);
      if (row === undefined) continue;
      // History keeps a deleted tab: its log, and a snapshot if it never took a step.
      ensureBase(tx, id, row.rev);
      tx.delete(blocks).where(eq(blocks.tab, id)).run();
      tx.update(tabs).set({ deleted: rev, rev }).where(eq(tabs.id, id)).run();
    }
    for (const id of touched) {
      const tab = meta.get(id);
      if (tab === undefined) continue;
      tx.insert(tabs)
        .values({ ...tab, rev, version: 0 })
        .onConflictDoUpdate({
          target: tabs.id,
          set: { title: tab.title, sort: tab.sort, parent: tab.parent, rev },
        })
        .run();
    }
    // Rows of every rewritten tab go first, so a block may move between tabs in one write.
    const client = serverClient();
    const changed: { tab: string; from: number; steps: Step[]; doc: ReturnType<typeof docOf> }[] =
      [];
    for (const [tab, list] of checked) {
      const row = stored.get(tab);
      if (row === undefined) {
        ensureBase(tx, tab, rev, list);
        continue;
      }
      ensureBase(tx, tab, row.rev);
      const before = docOf(currentBlocks(tx, tab));
      const made = replaceSteps(before, list);
      if (made.length === 0) continue;
      const after = applySteps(before, made);
      if ("failed" in after) return invalid(`Tab ${tab}: ${after.failed}`);
      changed.push({ tab, from: row.version, steps: made, doc: after.doc });
    }
    if (checked.size > 0)
      tx.delete(blocks)
        .where(inArray(blocks.tab, [...checked.keys()]))
        .run();
    for (const [tab, list] of checked)
      list.forEach((node, position) =>
        tx
          .insert(blocks)
          .values({ id: String(node.attrs?.["id"]), tab, position, node: JSON.stringify(node) })
          .run(),
      );
    for (const entry of changed) {
      appendSteps(tx, {
        ...entry,
        rev,
        client,
        author: authorOf(caller),
        at: now.toISOString(),
      });
      registerSuggestions(tx, caller, entry.tab, entry.doc, now);
    }
    if (write.id !== undefined) tx.insert(writes).values({ id: write.id, rev }).run();
    return { ok: true as const, value: { rev } };
  });
}

/** What a page posts: the steps its collab plugin made on `tab` since `version`. */
export type StepPost = { tab: string; version: number; steps: unknown[]; client: string };

const clientPattern = /^[A-Za-z0-9_-]{8,64}$/;

/** A step post's body, checked for form; acceptSteps checks the steps against the tab. */
export function parseSteps(body: unknown): Outcome<StepPost & { since: number }> {
  const value = record(body);
  if (value === undefined) return invalid("Send {tab, version, steps, client, since}.");
  const { tab, version, steps: list, client, since } = value;
  if (!isTabId(tab)) return invalid("tab is the id of the tab the steps were made on.");
  if (typeof version !== "number" || !Number.isInteger(version) || version < 0)
    return invalid("version is the tab's version the steps were made on.");
  if (!Array.isArray(list) || list.length === 0)
    return invalid("steps is a list of ProseMirror steps as JSON.");
  // Only a size refusal tells the sender to send fewer at a time; every other one is final.
  if (new TextEncoder().encode(JSON.stringify(list)).length > maxStepBytes)
    return {
      ok: false,
      error: "too-large",
      message: `One post carries at most ${maxStepBytes} bytes of steps; send them in turns.`,
    };
  // One step is one row of the log: the page splits a larger one (a paste of many blocks) first.
  if (list.some((step) => new TextEncoder().encode(JSON.stringify(step)).length > maxStepJson))
    return invalid(`One step carries at most ${maxStepJson} bytes; split it block by block.`);
  if (typeof client !== "string" || !clientPattern.test(client) || client.startsWith("server-"))
    return invalid("client is the sender's own name: 8 to 64 letters, digits, _ or -.");
  if (typeof since !== "number" || !Number.isInteger(since) || since < 0)
    return invalid("since is the document rev the sender has caught up to.");
  return { ok: true, value: { tab, version, steps: list, client, since } };
}

/**
 * Accepts steps made on the tab at `version`, all or nothing, as one new rev. A tab that has moved
 * past `version`, or that was deleted, refuses them as a conflict: the sender catches up, rebases
 * and sends again. Steps that do not apply, or whose result breaks the schema or reuses another
 * block's id, are refused as invalid.
 */
export function acceptSteps(
  db: Database,
  caller: Caller,
  post: StepPost,
  now: Date,
): Outcome<{ rev: number; version: number; suggested?: boolean }> {
  if (!caller.can("data.write")) return forbidden();
  const parsed: Step[] = [];
  for (const json of post.steps) {
    const step = parseStep(json);
    if (step === undefined) return invalid("A step is not one this document's schema reads.");
    parsed.push(step);
  }
  return db.transaction((tx) => {
    const writable = headForWrite(tx);
    if (!writable.ok) return writable;
    const tab = tx.select().from(tabs).where(eq(tabs.id, post.tab)).get();
    if (tab === undefined) return invalid(`There is no tab ${post.tab}.`);
    if (tab.deleted !== null)
      return {
        ok: false as const,
        error: "conflict" as const,
        message: `Tab ${post.tab} was deleted at rev ${tab.deleted}.`,
      };
    if (tab.version !== post.version)
      return {
        ok: false as const,
        error: "conflict" as const,
        message: `Tab ${post.tab} is at version ${tab.version}, past the version ${post.version} these steps were made on.`,
      };
    ensureBase(tx, post.tab, tab.rev);
    const before = docOf(currentBlocks(tx, post.tab));
    const result = applySteps(before, parsed);
    if ("failed" in result) return invalid(`A step does not apply: ${result.failed}`);
    const problem =
      checkDoc(result.doc, new Set(), [before]) ??
      fileProblem(tx, result.doc, [before]) ??
      idProblem(tx, new Map([[post.tab, blockJson(result.doc)]]));
    if (problem !== undefined) return invalid(problem);
    const notTheirs = suggestionProblem(tx, caller, before, result.doc);
    if (notTheirs !== undefined)
      return { ok: false as const, error: "forbidden" as const, message: notTheirs };
    const rev = nextRev(tx, caller, now);
    if (rev === undefined) return noHead();
    const version = appendSteps(tx, {
      tab: post.tab,
      from: post.version,
      steps: parsed,
      doc: result.doc,
      rev,
      client: post.client,
      author: authorOf(caller),
      at: now.toISOString(),
    });
    const suggested = registerSuggestions(tx, caller, post.tab, result.doc, now) > 0;
    return { ok: true as const, value: { rev, version, ...(suggested ? { suggested } : {}) } };
  });
}

/** One step as a catch-up carries it. */
export type LoggedStep = { tab: string; version: number; step: unknown; client: string };

/**
 * What a page needs to reach `rev` from `since`: the document's settings and tabs as they are at
 * `head`, the rev the document had when this was read, and every step written after `since`, in
 * order. `more` says the steps stop short, at `rev`, and the page asks again from there.
 */
export type CatchUp = {
  since: number;
  rev: number;
  head: number;
  more: boolean;
  settings: Settings;
  tabs: (TabMeta & { version: number })[];
  steps: LoggedStep[];
};

export const catchUpSteps = 2000;

export function stepsSince(
  db: Database,
  caller: Caller,
  since: number,
  limit = catchUpSteps,
): Outcome<CatchUp> {
  if (!caller.can("data.read"))
    return {
      ok: false,
      error: "forbidden",
      message: "Your access does not include reading this document.",
    };
  return db.transaction((tx) => {
    const head = tx.select().from(document).where(eq(document.key, "doc")).get();
    if (head === undefined) return noHead();
    const query = (upTo: number, cap?: number) => {
      const q = tx
        .select({
          tab: steps.tab,
          version: steps.version,
          rev: steps.rev,
          step: steps.step,
          client: steps.client,
        })
        .from(steps)
        .where(and(gt(steps.rev, since), lte(steps.rev, upTo)))
        .orderBy(asc(steps.rev), asc(steps.tab), asc(steps.version));
      return cap === undefined ? q.all() : q.limit(cap).all();
    };
    let rows = query(head.rev, limit + 1);
    let rev = head.rev;
    let more = false;
    const cut = rows[limit];
    if (cut !== undefined) {
      // Stop at a whole rev: the last before the first one that did not fit, or the first rev
      // alone, however many steps it has.
      const first = rows[0]?.rev ?? cut.rev;
      rev = cut.rev > first ? cut.rev - 1 : first;
      rows = query(rev);
      more = true;
    }
    const tabRows = tx.select().from(tabs).where(isNull(tabs.deleted)).all();
    return {
      ok: true as const,
      value: {
        since,
        rev,
        head: head.rev,
        more,
        settings: {
          lang: head.lang,
          textFont: isFont(head.textFont) ? head.textFont : defaultSettings.textFont,
          headingFont: isFont(head.headingFont) ? head.headingFont : defaultSettings.headingFont,
          wide: head.wide,
        },
        tabs: tabRows.map(({ id, title, sort, parent, version }) => ({
          id,
          title,
          sort,
          parent,
          version,
        })),
        steps: rows.map((row) => ({
          tab: row.tab,
          version: row.version,
          step: JSON.parse(row.step) as unknown,
          client: row.client,
        })),
      },
    };
  });
}

/** The event published after accepted steps, when it fits; otherwise `{rev}` alone. */
export type LiveEvent =
  | { rev: number; tab: string; version: number; steps: unknown[]; client: string }
  | { rev: number };

/** An event stays under the platform's 16 KiB with room to spare. */
const eventBudget = 15 * 1024;

export function liveEvent(rev: number, post?: StepPost): LiveEvent {
  if (post === undefined) return { rev };
  const full = {
    rev,
    tab: post.tab,
    version: post.version,
    steps: post.steps,
    client: post.client,
  };
  return new TextEncoder().encode(JSON.stringify(full)).length <= eventBudget ? full : { rev };
}
