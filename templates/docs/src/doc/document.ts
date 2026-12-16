// The document as stored and sent: a versioned envelope of settings and tabs, each tab a list of
// top-level blocks as ProseMirror node JSON. `v` names the shape. readDocument accepts every shape
// this app has ever written and answers the current one, so a document written by any earlier
// release opens in every later one; it refuses a `v` newer than it knows.
import type { Node } from "prosemirror-model";
import { checkChart } from "./chart";
import { isReference } from "@bricole/sdk/server";
import { artifactRefRule, checkCells, idPattern, identified, safeHref, schema } from "./schema";

/**
 * The shape this release writes. v2 adds two block types, `pending` and `instructions`. v3 adds
 * images, attachments, charts and diagrams, and the chips: mentions, dates, dropdowns and links to
 * a tab or another artifact. Each shape's JSON is the one before it otherwise, so an older document
 * reads as the current shape unchanged, and a release that knows only an older shape refuses a
 * document that may hold the newer types.
 */
export const currentVersion = 4;

export const fonts = {
  funnel: '"Funnel Sans", ui-sans-serif, system-ui, sans-serif',
  sans: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
  serif: 'Charter, "Bitstream Charter", "Iowan Old Style", Georgia, Cambria, serif',
  humanist: 'Seravek, "Gill Sans Nova", Ubuntu, Calibri, "DejaVu Sans", sans-serif',
  rounded: 'ui-rounded, "SF Pro Rounded", "Hiragino Maru Gothic ProN", system-ui, sans-serif',
  mono: 'ui-monospace, "SF Mono", "Cascadia Code", Menlo, Consolas, monospace',
} as const;
export type Font = keyof typeof fonts;
export const fontNames: Record<Font, string> = {
  funnel: "Funnel",
  sans: "System",
  serif: "Serif",
  humanist: "Humanist",
  rounded: "Rounded",
  mono: "Mono",
};
export const isFont = (value: unknown): value is Font =>
  typeof value === "string" && Object.hasOwn(fonts, value);

/** A BCP 47 language tag such as en, fr-CA or zh-Hant. */
export const isLang = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8}){0,3}$/.test(value);

export type Settings = { lang: string; textFont: Font; headingFont: Font; wide: boolean };
export const defaultSettings: Settings = {
  lang: "en",
  textFont: "funnel",
  headingFont: "funnel",
  wide: false,
};

/** ProseMirror's node JSON, as Node.toJSON writes it. */
export type NodeJson = {
  type: string;
  attrs?: Record<string, unknown>;
  content?: NodeJson[];
  marks?: { type: string; attrs?: Record<string, unknown> }[];
  text?: string;
};

export type TabMeta = {
  id: string;
  title: string;
  /** Orders tabs among their siblings by plain string comparison (sortKeyBetween). */
  sort: string;
  /** The tab this one is a sub-tab of, or null at the top level. */
  parent: string | null;
};
export type Tab = TabMeta & { blocks: NodeJson[] };
export type DocumentV1 = Settings & { v: 1; tabs: Tab[] };
export type DocumentV2 = Settings & { v: 2; tabs: Tab[] };
export type DocumentV3 = Settings & { v: 3; tabs: Tab[] };
export type DocumentV4 = Settings & { v: 4; tabs: Tab[] };
export type Document = DocumentV4;

export type Read<T> = { ok: true; value: T } | { ok: false; message: string };

const tabIdPattern = /^[A-Za-z0-9_-]{1,40}$/;
export const isTabId = (value: unknown): value is string =>
  typeof value === "string" && tabIdPattern.test(value);
export const isSortKey = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-z]{1,64}$/.test(value) && !value.endsWith("0");
export const maxTitle = 120;
export const maxBlocks = 2000;
/** One block's JSON at most: well inside a SQLite statement's 100 KB. */
export const maxBlockBytes = 64 * 1024;
/** The most changes one write to api/doc carries. */
export const maxChanges = 64;
/**
 * The most bytes of step JSON one post to api/steps carries: room for hours of offline typing in
 * one post. A page with more sends them in turns, cut between its transactions.
 */
export const maxStepBytes = 4 * 1024 * 1024;

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/**
 * Builds and checks one tab's blocks against the schema: types, content, attributes, link targets,
 * and an id on every block that has one. Ids must also be new to `seen`, which collects them. A
 * write passes `accepted`, the tab as it stood, and gets checkCells' write check.
 */
export function readBlocks(
  blocks: unknown,
  seen: Set<string>,
  accepted?: readonly Node[],
): Read<Node> {
  if (!Array.isArray(blocks))
    return { ok: false, message: `A tab holds 1 to ${maxBlocks} blocks.` };
  let doc: Node;
  try {
    doc = schema.nodeFromJSON({ type: "doc", content: blocks });
  } catch (error) {
    return {
      ok: false,
      message: `A block does not fit the document's schema: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  const problem = checkDoc(doc, seen, accepted);
  return problem === undefined ? { ok: true, value: doc } : { ok: false, message: problem };
}

/**
 * Checks a tab's doc node, however it was made (from JSON, or by applying steps): its size, the
 * schema's content rules, the cells, link targets and a unique id on every block that has one.
 * Ids must be new to `seen`, which collects them. A write passes `accepted`, the tab as it stood
 * (and, for a restore, as it was), so its new tables get checkCells' write check; a read does not.
 * Answers the problem, or undefined.
 */
export function checkDoc(
  doc: Node,
  seen: Set<string>,
  accepted?: readonly Node[],
): string | undefined {
  if (doc.childCount === 0 || doc.childCount > maxBlocks)
    return `A tab holds 1 to ${maxBlocks} blocks.`;
  for (let at = 0; at < doc.childCount; at++)
    if (new TextEncoder().encode(JSON.stringify(doc.child(at).toJSON())).length > maxBlockBytes)
      return `One block's JSON is at most ${maxBlockBytes} bytes.`;
  try {
    doc.check();
    checkCells(doc, accepted);
  } catch (error) {
    return `A block does not fit the document's schema: ${error instanceof Error ? error.message : String(error)}`;
  }
  // A write keeps or removes an older chip that does not open, wherever it moves, but adds none:
  // each such reference appears at most as often as in the tab as it stood (or as restored).
  if (accepted !== undefined) {
    const held = new Map<string, number>();
    for (const before of accepted)
      for (const [ref, count] of olderRefs(before))
        held.set(ref, Math.max(held.get(ref) ?? 0, count));
    for (const [ref, count] of olderRefs(doc))
      if (count > (held.get(ref) ?? 0)) return artifactRefRule;
  }
  let problem: string | undefined;
  doc.descendants((node) => {
    if (problem !== undefined) return false;
    if (identified.has(node.type.name)) {
      const id: unknown = node.attrs["id"];
      if (typeof id !== "string" || !idPattern.test(id)) problem = `A ${node.type.name} has no id.`;
      else if (seen.has(id)) problem = `The block id ${id} is used twice.`;
      else seen.add(id);
    }
    for (const mark of node.marks)
      if (mark.type === schema.marks["link"] && !safeHref(mark.attrs["href"]))
        problem = "A link is http, https, mailto or #<block id>.";
    if (node.type === schema.nodes["chart"]) {
      const chart = checkChart(node.attrs["definition"], node.attrs["sources"]);
      if (chart !== undefined) problem = `Chart ${String(node.attrs["id"])}: ${chart}`;
    }
    return true;
  });
  return problem;
}

/** How often each chip reference outside the SDK's rule appears in `doc`. */
function olderRefs(doc: Node): Map<string, number> {
  const counts = new Map<string, number>();
  doc.descendants((node) => {
    const ref = String(node.attrs["ref"]);
    if (node.type === schema.nodes["artifact_link"] && !isReference(ref))
      counts.set(ref, (counts.get(ref) ?? 0) + 1);
    return true;
  });
  return counts;
}

/** Adds every block id in `list` to `into`, nested blocks' included. */
export function collectIds(list: readonly NodeJson[], into: Set<string>): Set<string> {
  for (const node of list) {
    const id = node.attrs?.["id"];
    if (typeof id === "string") into.add(id);
    if (node.content !== undefined) collectIds(node.content, into);
  }
  return into;
}

/** Checks one tab's title, order key and parent, not its blocks. */
export function readTabMeta(value: unknown): Read<TabMeta> {
  const tab = record(value);
  if (tab === undefined) return { ok: false, message: "A tab is an object." };
  const { id, title, sort, parent } = tab;
  if (!isTabId(id)) return { ok: false, message: "A tab id is 1 to 40 letters, digits, _ or -." };
  if (typeof title !== "string" || title.trim() === "" || title.length > maxTitle)
    return { ok: false, message: `A tab's title is 1 to ${maxTitle} characters.` };
  if (!isSortKey(sort))
    return { ok: false, message: "A tab's sort key is lowercase base-36, not ending in 0." };
  if (parent !== null && !isTabId(parent))
    return { ok: false, message: "A tab's parent is a tab id or null." };
  return { ok: true, value: { id, title, sort, parent } };
}

/** Each shape before the current one, upgraded one step. */
const upgrades: Record<number, (older: Record<string, unknown>) => Record<string, unknown>> = {
  // v2 only adds block types: every v1 block is a v2 block as it is.
  1: (older) => ({ ...older, v: 2 }),
  // v3 only adds block and inline types.
  2: (older) => ({ ...older, v: 3 }),
  // v4 only adds the suggestion marks: a release before it cannot read a tab that holds one.
  3: (older) => ({ ...older, v: 4 }),
};

/**
 * Any document this app has written, as the current shape, checked in full: settings, tabs, the
 * tab tree (one level of sub-tabs, parents that exist) and every block against the schema.
 */
export function readDocument(raw: unknown): Read<Document> {
  let value = record(raw);
  if (value === undefined) return { ok: false, message: "A document is an object." };
  const version = value["v"];
  if (typeof version !== "number" || !Number.isInteger(version) || version < 1)
    return { ok: false, message: "A document names its shape as v, a whole number from 1." };
  if (version > currentVersion)
    return {
      ok: false,
      message: `This document was written in shape v${version}, newer than this release reads (v${currentVersion}). Publish the newer release.`,
    };
  for (let at = version; at < currentVersion; at++) {
    const upgrade = upgrades[at];
    if (upgrade === undefined) return { ok: false, message: `No upgrade from shape v${at}.` };
    value = upgrade(value);
  }
  const { lang, textFont, headingFont, wide, tabs } = value;
  if (!isLang(lang)) return { ok: false, message: "lang is a language tag such as en or fr-CA." };
  if (!isFont(textFont) || !isFont(headingFont))
    return { ok: false, message: `Fonts are one of ${Object.keys(fonts).join(", ")}.` };
  if (typeof wide !== "boolean") return { ok: false, message: "wide is true or false." };
  if (!Array.isArray(tabs) || tabs.length === 0)
    return { ok: false, message: "A document has at least one tab." };
  const seen = new Set<string>();
  const read: Tab[] = [];
  for (const item of tabs) {
    const meta = readTabMeta(item);
    if (!meta.ok) return meta;
    if (read.some((tab) => tab.id === meta.value.id))
      return { ok: false, message: `The tab id ${meta.value.id} is used twice.` };
    const blocks = readBlocks(record(item)?.["blocks"], seen);
    if (!blocks.ok) return { ok: false, message: `Tab ${meta.value.id}: ${blocks.message}` };
    read.push({ ...meta.value, blocks: blockJson(blocks.value) });
  }
  const tree = checkTree(read);
  if (tree !== undefined) return { ok: false, message: tree };
  return {
    ok: true,
    value: { v: currentVersion, lang, textFont, headingFont, wide, tabs: read },
  };
}

/** A sub-tab's parent exists and sits at the top level. */
export function checkTree(tabs: readonly TabMeta[]): string | undefined {
  const byId = new Map(tabs.map((tab) => [tab.id, tab]));
  for (const tab of tabs) {
    if (tab.parent === null) continue;
    const parent = byId.get(tab.parent);
    if (parent === undefined || parent.id === tab.id)
      return `Tab ${tab.id} names a parent that is not a tab.`;
    if (parent.parent !== null) return `Tab ${tab.id}'s parent is itself a sub-tab.`;
  }
  return undefined;
}

/** A tab's top-level blocks as JSON. */
export function blockJson(doc: Node): NodeJson[] {
  const blocks: NodeJson[] = [];
  doc.forEach((block) => blocks.push(block.toJSON() as NodeJson));
  return blocks;
}

/** Tabs in reading order: top-level tabs by sort key, each followed by its sub-tabs. */
export function orderTabs<T extends TabMeta>(tabs: readonly T[]): T[] {
  const bySort = (a: T, b: T) =>
    a.sort < b.sort ? -1 : a.sort > b.sort ? 1 : a.id < b.id ? -1 : 1;
  const top = tabs.filter((tab) => tab.parent === null).toSorted(bySort);
  return top.flatMap((tab) => [
    tab,
    ...tabs.filter((child) => child.parent === tab.id).toSorted(bySort),
  ]);
}

/** A short content hash of a block's JSON (FNV-1a, 32 bits), so a reader can tell it changed. */
export function blockHash(block: NodeJson): string {
  let hash = 0x811c9dc5;
  for (const char of JSON.stringify(block)) {
    hash ^= char.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(36).padStart(7, "0");
}

const digits = "0123456789abcdefghijklmnopqrstuvwxyz";

/**
 * A sort key strictly between `before` and `after` (either may be null for an open end). Keys are
 * base-36 fractions that never end in 0, so there is always room for another between two.
 */
export function sortKeyBetween(before: string | null, after: string | null): string {
  const a = before ?? "";
  let b = after;
  if (b !== null && a >= b) throw new RangeError("before sorts after after.");
  let key = "";
  for (let i = 0; ; i++) {
    const low = i < a.length ? digits.indexOf(a.charAt(i)) : 0;
    const high = b !== null && i < b.length ? digits.indexOf(b.charAt(i)) : 36;
    if (high - low > 1) return key + digits.charAt(Math.ceil((low + high) / 2));
    key += digits.charAt(low);
    // Once a digit is below b's, every later digit is free up to the top.
    if (high - low === 1) b = null;
  }
}

/**
 * New sort keys that put `tab` at `index` among `siblings` (in reading order, `tab` among them or
 * not). Answers `tab` with its new key first, then any sibling after it whose key no longer sorts
 * after it: two people who picked the same key at once leave a tie that orderTabs breaks by id, and
 * a tab placed between those two moves the second one up past it rather than fail.
 */
export function placeAt<T extends TabMeta>(siblings: readonly T[], tab: T, index: number): T[] {
  const rest = siblings.filter((each) => each.id !== tab.id);
  const before = rest[index - 1]?.sort ?? null;
  const later = rest.slice(index);
  const upper = later.find((each) => before === null || each.sort > before)?.sort ?? null;
  const placed = { ...tab, sort: sortKeyBetween(before, upper) };
  const changed: T[] = [placed];
  let previous = placed.sort;
  later.forEach((each, at) => {
    if (each.sort > previous) {
      previous = each.sort;
      return;
    }
    const above = later.slice(at + 1).find((next) => next.sort > previous)?.sort ?? null;
    previous = sortKeyBetween(previous, above);
    changed.push({ ...each, sort: previous });
  });
  return changed;
}
