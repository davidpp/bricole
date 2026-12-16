// How a tab looks to an agent: each block as a short line with its id and hash, so a call can aim
// at it without reading the whole tab, and the words of the tab as searchable text with character
// ranges that address them back.
import type { Node } from "prosemirror-model";
import { blockHash, type NodeJson } from "../doc/document";
import { blockMarkdown } from "../doc/markdown";
import { identified } from "../doc/schema";

/** The first characters of a block's words that an outline prints. */
export const previewChars = 120;

/** One block as an outline prints it. Containers list what they hold; a table, its shape. */
export type OutlineBlock = {
  id: string;
  type: string;
  h: string;
  text?: string;
  level?: number;
  intent?: string;
  checked?: boolean | null;
  tone?: string;
  language?: string | null;
  rows?: number;
  cols?: number;
  header?: string[];
  items?: OutlineBlock[];
};

export const hashOf = (node: Node) => blockHash(node.toJSON() as NodeJson);

const preview = (text: string) =>
  text.length > previewChars ? `${text.slice(0, previewChars)}…` : text;

/** The words of a textblock as find and search read them: a chip or line break is U+FFFC. */
export function textOf(block: Node): string {
  let text = "";
  block.forEach((child) => (text += child.isText ? (child.text ?? "") : "￼"));
  return text;
}

export function outlineOf(node: Node): OutlineBlock {
  const id = String(node.attrs["id"]);
  const out: OutlineBlock = { id, type: node.type.name, h: hashOf(node) };
  const { name } = node.type;
  if (node.isTextblock) out.text = preview(name === "code_block" ? node.textContent : textOf(node));
  if (name === "heading") out.level = Number(node.attrs["level"]);
  if (name === "pending") out.intent = String(node.attrs["intent"]);
  if (name === "list_item") out.checked = node.attrs["checked"] as boolean | null;
  if (name === "callout") out.tone = String(node.attrs["tone"]);
  if (name === "code_block") out.language = node.attrs["language"] as string | null;
  if (name === "table") {
    out.rows = node.childCount;
    out.cols = 0;
    node.firstChild?.forEach(
      (cell) => (out.cols = (out.cols ?? 0) + Number(cell.attrs["colspan"])),
    );
    const header: string[] = [];
    node.firstChild?.forEach((cell) => header.push(preview(cell.textContent)));
    out.header = header;
    return out;
  }
  if (!node.isTextblock && !node.isAtom) {
    const items: OutlineBlock[] = [];
    node.forEach((child) => {
      if (identified.has(child.type.name)) items.push(outlineOf(child));
    });
    if (items.length > 0) out.items = items;
  }
  return out;
}

/** A block in full, as a view read prints it. */
export function viewOf(node: Node, as: "markdown" | "blocks"): Record<string, unknown> {
  const head = { id: String(node.attrs["id"]), type: node.type.name, h: hashOf(node) };
  if (as === "blocks") return { ...head, node: node.toJSON() };
  if (node.type.name === "list_item") {
    const parts: string[] = [];
    node.forEach((child) => parts.push(blockMarkdown(child)));
    return { ...head, markdown: parts.join("\n\n") };
  }
  return { ...head, markdown: blockMarkdown(node) };
}

/** Every identified node in a doc, by id, with its position. */
export function locate(doc: Node, id: string): { node: Node; pos: number } | undefined {
  let found: { node: Node; pos: number } | undefined;
  doc.descendants((node, pos) => {
    if (found !== undefined) return false;
    if (node.attrs["id"] === id && identified.has(node.type.name)) {
      found = { node, pos };
      return false;
    }
    return true;
  });
  return found;
}

/** One place a find or a search matched: a textblock, and characters in its words. */
export type Match = { block: string; pos: number; from: number; to: number };

/**
 * Lower case that keeps every offset: a character whose lower case is longer or shorter (İ lowers
 * to two code units) stays as it is, so a match's offsets are the original words' offsets.
 */
function fold(text: string): string {
  let out = "";
  for (const char of text) {
    const lower = char.toLowerCase();
    out += lower.length === char.length ? lower : char;
  }
  return out;
}

/**
 * Every place `text` stands in the textblocks inside `scope` (the whole doc by default), in reading
 * order. A match never crosses a block, a line break or a chip. Matches do not overlap unless
 * `overlapping` is set: relocating a quote counts every place it could stand, so `aaa` stands
 * twice in `aaaa` and is ambiguous there.
 */
export function findText(
  doc: Node,
  text: string,
  options: {
    caseSensitive?: boolean;
    overlapping?: boolean;
    scope?: { node: Node; pos: number };
  } = {},
): Match[] {
  if (text === "") return [];
  const folded = options.caseSensitive === false;
  const needle = folded ? fold(text) : text;
  const step = options.overlapping === true ? 1 : needle.length;
  const matches: Match[] = [];
  const scan = (words: string, id: string, pos: number) => {
    const hay = folded ? fold(words) : words;
    for (let at = hay.indexOf(needle); at !== -1; at = hay.indexOf(needle, at + step))
      matches.push({ block: id, pos, from: at, to: at + needle.length });
  };
  const visit = (node: Node, pos: number) => {
    if (!node.isTextblock) return true;
    scan(
      node.type.name === "code_block" ? node.textContent : textOf(node),
      String(node.attrs["id"]),
      pos,
    );
    return false;
  };
  const scope = options.scope;
  if (scope === undefined) doc.descendants(visit);
  else if (scope.node.isTextblock) visit(scope.node, scope.pos);
  else scope.node.descendants((node, pos) => visit(node, scope.pos + 1 + pos));
  return matches;
}

/** The id of the top-level block that holds a position. */
export function topAt(doc: Node, pos: number): string {
  const resolved = doc.resolve(Math.min(pos + 1, doc.content.size));
  const top = resolved.depth >= 1 ? resolved.node(1) : doc.nodeAt(pos);
  return String(top?.attrs["id"]);
}
