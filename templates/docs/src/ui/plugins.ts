// The editor's behaviour beyond the slash menu: an id on every block, keys, Markdown shortcuts as
// you type, the drag handle, links, and the views for check items, toggles and the table of
// contents. Everything here acts on the view only; saving reads the document from the outside.
import { baseKeymap, chainCommands, exitCode, toggleMark } from "prosemirror-commands";
import { dropCursor } from "prosemirror-dropcursor";
import { gapCursor } from "prosemirror-gapcursor";
import { history, redo, undo } from "prosemirror-history";
import { InputRule, inputRules, wrappingInputRule } from "prosemirror-inputrules";
import { keymap } from "prosemirror-keymap";
import { type Attrs, type Node, type NodeType, Slice } from "prosemirror-model";
import { liftListItem, sinkListItem, splitListItem } from "prosemirror-schema-list";
import {
  type Command,
  type EditorState,
  NodeSelection,
  Plugin,
  PluginKey,
  TextSelection,
} from "prosemirror-state";
import { columnResizing, goToNextCell, TableView, tableEditing } from "prosemirror-tables";
import { Decoration, DecorationSet, type EditorView, type NodeView } from "prosemirror-view";
import { contents } from "../doc/export";
import { fromMarkdown } from "../doc/markdown";
import { identified, newId, schema } from "../doc/schema";
import { blockMenu } from "./blockMenuState";
import type { MenuState } from "./menu";
import { linkPanel, richViews, sourceEditing } from "./blocks";
import { suggestingOn } from "./suggesting";
import { chipMenu } from "./chipMenu";
import { heading, keptAttrs, listItem, marks, openToggles, paragraph, setType } from "./commands";
import { uploads } from "./uploads";

const nodes = schema.nodes;
const need = <T>(value: T | undefined, what: string): T => {
  if (value === undefined) throw new Error(`The schema has no ${what}.`);
  return value;
};
const bulletList = need(nodes["bullet_list"], "bullet_list");
const orderedList = need(nodes["ordered_list"], "ordered_list");
const blockquote = need(nodes["blockquote"], "blockquote");
const codeBlock = need(nodes["code_block"], "code_block");
const hardBreak = need(nodes["hard_break"], "hard_break");
const horizontalRule = need(nodes["horizontal_rule"], "horizontal_rule");

/** Gives every block an id, and a new one to a block whose id another block already has. */
export const blockIds = new Plugin({
  appendTransaction(transactions, _, state) {
    if (!transactions.some((tr) => tr.docChanged)) return null;
    const seen = new Set<string>();
    const tr = state.tr;
    state.doc.descendants((node, pos) => {
      if (!identified.has(node.type.name)) return true;
      const id: unknown = node.attrs["id"];
      if (typeof id !== "string" || seen.has(id)) tr.setNodeAttribute(pos, "id", newId());
      else seen.add(id);
      return true;
    });
    return tr.docChanged ? tr.setMeta("addToHistory", false) : null;
  },
});

/** Enter in a check item makes another unchecked item; elsewhere in a list, a plain one. */
const splitItem: Command = (state, dispatch) => {
  const { $from } = state.selection;
  for (let depth = $from.depth; depth > 0; depth--) {
    const node = $from.node(depth);
    if (node.type === listItem)
      return splitListItem(
        listItem,
        node.attrs["checked"] === null ? undefined : { checked: false },
      )(state, dispatch);
  }
  return false;
};

const insertBreak: Command = (state, dispatch) => {
  dispatch?.(state.tr.replaceSelectionWith(hardBreak.create()).scrollIntoView());
  return true;
};

const editingKeys = keymap({
  "Mod-z": undo,
  "Shift-Mod-z": redo,
  "Mod-y": redo,
  "Mod-b": toggleMark(marks.strong),
  "Mod-i": toggleMark(marks.em),
  "Mod-u": toggleMark(marks.underline),
  "Mod-Shift-x": toggleMark(marks.strike),
  "Mod-e": toggleMark(marks.code),
  "Mod-Alt-0": setType(paragraph),
  "Mod-Alt-1": setType(heading, { level: 1 }),
  "Mod-Alt-2": setType(heading, { level: 2 }),
  "Mod-Alt-3": setType(heading, { level: 3 }),
  "Shift-Enter": chainCommands(exitCode, insertBreak),
  "Mod-Enter": chainCommands(exitCode, insertBreak),
  Enter: splitItem,
  Tab: chainCommands(goToNextCell(1), sinkListItem(listItem)),
  "Shift-Tab": chainCommands(goToNextCell(-1), liftListItem(listItem)),
});

/** textblockTypeInputRule, keeping the block's id and alignment like setType. */
const typeRule = (pattern: RegExp, to: NodeType, attrs: (match: RegExpMatchArray) => Attrs) =>
  new InputRule(pattern, (state, match, start, end) => {
    const $start = state.doc.resolve(start);
    if (!$start.node(-1).canReplaceWith($start.index(-1), $start.indexAfter(-1), to)) return null;
    return state.tr
      .delete(start, end)
      .setBlockType(start, start, to, (old) => keptAttrs(old, to, attrs(match)));
  });

/** Markdown typed at the start of a paragraph becomes the block it names. */
const markdownShortcuts = inputRules({
  rules: [
    typeRule(/^(#{1,6})\s$/, heading, (match) => ({ level: match[1]?.length ?? 1 })),
    wrappingInputRule(/^\s*([-+*])\s$/, bulletList),
    wrappingInputRule(
      /^(\d+)\.\s$/,
      orderedList,
      (match) => ({ start: Number(match[1]) }),
      (match, node) => node.childCount + Number(node.attrs["start"]) === Number(match[1]),
    ),
    new InputRule(/^\[( |x)?\]\s$/, (state, match, start, end) => {
      const tr = state.tr.delete(start, end);
      const $start = tr.doc.resolve(start);
      const range = $start.blockRange();
      if (range === null) return null;
      const wrapped = bulletList.create(
        { id: newId() },
        listItem.create({ id: newId(), checked: match[1] === "x" }, $start.parent),
      );
      tr.replaceWith(range.start, range.end, wrapped);
      return tr;
    }),
    wrappingInputRule(/^\s*>\s$/, blockquote),
    typeRule(/^```([\w#+.-]*)\s$/, codeBlock, (match) => ({
      language: match[1] || null,
    })),
    new InputRule(/^(?:---|\*\*\*|___)$/, (state, _match, start) => {
      const $start = state.doc.resolve(start);
      if ($start.parent.type !== paragraph) return null;
      return state.tr
        .replaceWith($start.before(), $start.after(), [
          horizontalRule.create({ id: newId() }),
          paragraph.create({ id: newId() }),
        ])
        .scrollIntoView();
    }),
  ],
});

/** "Type / for blocks" on the empty paragraph the caret is in. */
const hint = new Plugin({
  props: {
    decorations(state) {
      const { empty, $from } = state.selection;
      if (!empty || $from.parent.type !== paragraph || $from.parent.content.size) return null;
      // A contributor's page suggests words alone: it offers neither blocks nor @agent.
      if (suggestingOn()) return null;
      return DecorationSet.create(state.doc, [
        Decoration.node($from.before(), $from.after(), {
          "data-hint": "Type / for blocks, or @agent and what to write",
        }),
      ]);
    },
  },
});

/** Opens a link: one to a block scrolls to it; one to the web or mail opens beside the document. */
export function followLink(view: EditorView, href: string) {
  if (href.startsWith("#")) {
    const target = view.dom.querySelector(`[id="${CSS.escape(href.slice(1))}"]`);
    target?.scrollIntoView({ behavior: "smooth", block: "start" });
    return;
  }
  window.open(href, "_blank", "noopener,noreferrer");
}

const links = new Plugin({
  props: {
    handleClick(view, pos, event) {
      // A chip that links handles its own click (src/ui/blocks.ts).
      const link = (event.target as Element | null)?.closest?.("a[href]:not(.chip)");
      if (!link) return false;
      event.preventDefault();
      const mark = view.state.doc
        .resolve(pos)
        .marks()
        .find((m) => m.type === marks.link);
      const href = String(mark?.attrs["href"] ?? link.getAttribute("href") ?? "");
      // While editing, a plain click or tap places the caret and offers the link in a small panel
      // with Open, so a touch screen can follow it too; Ctrl or Cmd follows it at once.
      if (view.editable && !(event.metaKey || event.ctrlKey)) {
        // After this click's pointerup, which would otherwise light-dismiss the panel at once.
        if (href)
          setTimeout(() => linkPanel(link as HTMLElement, href, () => followLink(view, href)));
        return false;
      }
      followLink(view, href);
      return true;
    },
  },
});

/** Plain text that reads as Markdown is pasted as blocks; a shift-paste stays plain. */
const markdownPaste = new Plugin({
  props: {
    clipboardTextParser(text, $context, plain) {
      if (plain || $context.parent.type.spec.code) return null as unknown as Slice;
      const looks = /^(#{1,6} |[-*+] |\d+\. |> |```|\|.+\|)|\*\*|\]\(/m.test(text);
      if (!looks) return null as unknown as Slice;
      const parsed = fromMarkdown(text);
      return Slice.maxOpen(parsed.content);
    },
  },
});

// ---------------------------------------------------------------------------------------------
// Drag a block by its handle. A heading carries its section: everything up to the next heading of
// the same or a higher level.

const dragKey = new PluginKey<{ from: number; to: number } | null>("drag");

/** The top-level block at `pos`, and its section when it is a heading. */
function sectionAt(doc: Node, index: number): { from: number; to: number } {
  let from = 0;
  for (let i = 0; i < index; i++) from += doc.child(i).nodeSize;
  const node = doc.child(index);
  let to = from + node.nodeSize;
  if (node.type === heading) {
    const level = Number(node.attrs["level"]);
    for (let i = index + 1; i < doc.childCount; i++) {
      const next = doc.child(i);
      if (next.type === heading && Number(next.attrs["level"]) <= level) break;
      to += next.nodeSize;
    }
  }
  return { from, to };
}

function topIndexAt(view: EditorView, y: number, x: number): number | null {
  const found = view.posAtCoords({ left: x, top: y });
  if (found === null) return null;
  const $pos = view.state.doc.resolve(found.inside >= 0 ? found.inside : found.pos);
  return $pos.depth === 0 ? Math.min($pos.index(0), view.state.doc.childCount - 1) : $pos.index(0);
}

const grip =
  '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><g fill="currentColor"><circle cx="6" cy="4" r="1.2"/><circle cx="10" cy="4" r="1.2"/><circle cx="6" cy="8" r="1.2"/><circle cx="10" cy="8" r="1.2"/><circle cx="6" cy="12" r="1.2"/><circle cx="10" cy="12" r="1.2"/></g></svg>';

const dragHandle = new Plugin<{ from: number; to: number } | null>({
  key: dragKey,
  state: {
    init: (): { from: number; to: number } | null => null,
    apply: (tr, value) => {
      const meta = tr.getMeta(dragKey) as { from: number; to: number } | null | undefined;
      return meta === undefined ? value : meta;
    },
  },
  view(view) {
    const handle = document.createElement("button");
    handle.type = "button";
    handle.className = "drag-handle";
    handle.draggable = true;
    handle.tabIndex = -1;
    handle.setAttribute("aria-label", "Drag to move this block");
    handle.innerHTML = grip;
    handle.hidden = true;
    const host = view.dom.parentElement;
    host?.append(handle);
    let index: number | null = null;

    const place = (event: MouseEvent) => {
      if (!view.editable || suggestingOn()) return;
      const rect = view.dom.getBoundingClientRect();
      const at = topIndexAt(view, event.clientY, rect.left + 24);
      if (at === null) return;
      const dom = view.nodeDOM(sectionAt(view.state.doc, at).from);
      if (!(dom instanceof HTMLElement)) return;
      index = at;
      const box = dom.getBoundingClientRect();
      const parent = host?.getBoundingClientRect();
      if (!parent) return;
      handle.hidden = false;
      handle.style.top = `${box.top - parent.top + Math.min(box.height / 2, 14) - 12}px`;
      handle.style.left = `${box.left - parent.left - 30}px`;
    };
    host?.addEventListener("mousemove", place);
    handle.addEventListener("mousedown", () => {
      if (index === null) return;
      const range = sectionAt(view.state.doc, index);
      view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, range.from)));
    });
    handle.addEventListener("dragstart", (event) => {
      if (index === null || !event.dataTransfer) return;
      const range = sectionAt(view.state.doc, index);
      const slice = view.state.doc.slice(range.from, range.to);
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData(
        "text/plain",
        slice.content.textBetween(0, slice.content.size, "\n\n"),
      );
      const dom = view.nodeDOM(range.from);
      if (dom instanceof HTMLElement) event.dataTransfer.setDragImage(dom, 0, 0);
      view.dispatch(view.state.tr.setMeta(dragKey, range));
    });
    handle.addEventListener("dragend", () => view.dispatch(view.state.tr.setMeta(dragKey, null)));
    return {
      update() {
        if (!view.editable || suggestingOn()) handle.hidden = true;
      },
      destroy() {
        host?.removeEventListener("mousemove", place);
        handle.remove();
      },
    };
  },
  props: {
    handleDrop(view, event) {
      const range = dragKey.getState(view.state);
      if (!range) return false;
      event.preventDefault();
      const at = topIndexAt(view, event.clientY, event.clientX);
      if (at === null) return true;
      const { doc } = view.state;
      const target = sectionAt(doc, at);
      const dom = view.nodeDOM(target.from);
      const box = dom instanceof HTMLElement ? dom.getBoundingClientRect() : null;
      const before = box === null || event.clientY < box.top + box.height / 2;
      let to = target.from;
      if (!before) to += doc.child(at).nodeSize;
      if (to >= range.from && to <= range.to) {
        view.dispatch(view.state.tr.setMeta(dragKey, null));
        return true;
      }
      const slice = doc.slice(range.from, range.to);
      const tr = view.state.tr.delete(range.from, range.to);
      tr.insert(tr.mapping.map(to), slice.content).setMeta(dragKey, null);
      view.dispatch(tr.scrollIntoView());
      return true;
    },
  },
});

// ---------------------------------------------------------------------------------------------
// Node views

const chevron =
  '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M6 4l4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';

class ToggleView implements NodeView {
  dom: HTMLElement;
  contentDOM: HTMLElement;
  private button: HTMLButtonElement;
  private node: Node;
  constructor(node: Node) {
    this.node = node;
    this.dom = document.createElement("div");
    this.dom.className = "toggle";
    this.button = document.createElement("button");
    this.button.type = "button";
    this.button.className = "toggle-button";
    this.button.contentEditable = "false";
    this.button.innerHTML = chevron;
    this.button.addEventListener("mousedown", (event) => event.preventDefault());
    this.button.addEventListener("click", () => {
      const id = String(this.node.attrs["id"]);
      if (openToggles.has(id)) openToggles.delete(id);
      else openToggles.add(id);
      this.sync();
    });
    this.contentDOM = document.createElement("div");
    this.contentDOM.className = "toggle-body";
    this.dom.append(this.button, this.contentDOM);
    this.sync();
  }
  private sync() {
    const open = openToggles.has(String(this.node.attrs["id"]));
    this.dom.dataset["open"] = String(open);
    this.dom.id = String(this.node.attrs["id"]);
    this.button.setAttribute("aria-expanded", String(open));
    this.button.setAttribute("aria-label", open ? "Hide the rest" : "Show the rest");
  }
  update(node: Node) {
    if (node.type !== this.node.type) return false;
    this.node = node;
    this.sync();
    return true;
  }
}

class ItemView implements NodeView {
  dom: HTMLElement;
  contentDOM: HTMLElement;
  private box: HTMLInputElement | null = null;
  private node: Node;
  constructor(node: Node, view: EditorView, getPos: () => number | undefined) {
    this.node = node;
    this.dom = document.createElement("li");
    if (node.attrs["checked"] === null) {
      this.contentDOM = this.dom;
    } else {
      this.dom.className = "check";
      const box = document.createElement("input");
      box.type = "checkbox";
      box.contentEditable = "false";
      box.setAttribute("aria-label", "Done");
      box.addEventListener("mousedown", (event) => event.preventDefault());
      box.addEventListener("change", () => {
        const pos = getPos();
        if (pos === undefined || !view.editable) {
          box.checked = this.node.attrs["checked"] === true;
          return;
        }
        view.dispatch(view.state.tr.setNodeAttribute(pos, "checked", box.checked));
      });
      this.box = box;
      this.contentDOM = document.createElement("div");
      this.dom.append(box, this.contentDOM);
    }
    this.sync(view);
  }
  private sync(view: EditorView) {
    this.dom.id = String(this.node.attrs["id"]);
    if (this.box) {
      this.box.checked = this.node.attrs["checked"] === true;
      this.box.disabled = !view.editable;
      this.dom.dataset["checked"] = String(this.node.attrs["checked"]);
    }
  }
  update(node: Node) {
    if (
      node.type !== this.node.type ||
      (node.attrs["checked"] === null) !== (this.node.attrs["checked"] === null)
    )
      return false;
    this.node = node;
    if (this.box) {
      this.box.checked = node.attrs["checked"] === true;
      this.dom.dataset["checked"] = String(node.attrs["checked"]);
    }
    this.dom.id = String(node.attrs["id"]);
    return true;
  }
  ignoreMutation(mutation: { type: string; target: globalThis.Node }) {
    return mutation.type === "attributes" && mutation.target === this.box;
  }
}

/** Every table of contents on the page, redrawn after each change to the document. */
const contentsViews = new Set<ContentsView>();

class ContentsView implements NodeView {
  dom: HTMLElement;
  private node: Node;
  private view: EditorView;
  constructor(node: Node, view: EditorView) {
    this.node = node;
    this.view = view;
    this.dom = document.createElement("nav");
    this.dom.className = "toc";
    this.dom.contentEditable = "false";
    this.dom.setAttribute("aria-label", "Contents");
    contentsViews.add(this);
    this.render(view.state.doc);
  }
  render(doc: Node) {
    this.dom.id = String(this.node.attrs["id"]);
    const headings = contents(doc);
    if (headings.length === 0) {
      const empty = document.createElement("p");
      empty.className = "toc-empty";
      empty.textContent = "Headings 1 to 3 appear here as you add them.";
      this.dom.replaceChildren(empty);
      return;
    }
    const list = document.createElement("ol");
    for (const entry of headings) {
      const item = document.createElement("li");
      item.dataset["level"] = String(entry.attrs["level"]);
      const link = document.createElement("a");
      link.href = `#${String(entry.attrs["id"])}`;
      link.textContent = entry.textContent;
      link.addEventListener("click", (event) => {
        event.preventDefault();
        followLink(this.view, link.getAttribute("href") ?? "");
      });
      item.append(link);
      list.append(item);
    }
    this.dom.replaceChildren(list);
  }
  update(node: Node) {
    if (node.type !== this.node.type) return false;
    this.node = node;
    return true;
  }
  stopEvent() {
    return true;
  }
  ignoreMutation() {
    return true;
  }
  destroy() {
    contentsViews.delete(this);
  }
}

const contentsRefresh = new Plugin({
  view: () => ({
    update(view, previous: EditorState) {
      if (!view.state.doc.eq(previous.doc))
        for (const toc of contentsViews) toc.render(view.state.doc);
    },
  }),
});

export const nodeViews = {
  ...richViews,
  toggle: (node: Node) => new ToggleView(node),
  list_item: (node: Node, view: EditorView, getPos: () => number | undefined) =>
    new ItemView(node, view, getPos),
  toc: (node: Node, view: EditorView) => new ContentsView(node, view),
};

/** prosemirror-tables' view, which draws column widths, inside the frame that carries the table's width. */
class FramedTable extends TableView {
  constructor(node: Node, cellMinWidth: number) {
    super(node, cellMinWidth);
    this.dom.classList.add("table-frame");
    this.dom.dataset["width"] = String(node.attrs["width"]);
    this.table.id = String(node.attrs["id"]);
  }
  override update(node: Node): boolean {
    if (!super.update(node)) return false;
    this.dom.dataset["width"] = String(node.attrs["width"]);
    this.table.id = String(node.attrs["id"]);
    return true;
  }
}

/** Every plugin, in order: the slash menu's keys come before the editing keys. */
/** What the person asked their agent from a line: the pending block that holds the place. */
export type LineAsk = { block: string; text: string };
let askAgent: ((ask: LineAsk) => void) | null = null;
/** The page's handler for an `@agent` line; null where nobody may ask (read only, history). */
export function onAgentLine(handler: ((ask: LineAsk) => void) | null): void {
  askAgent = handler;
}

/**
 * Enter on a paragraph that starts with `@agent` and a request turns the line into a pending block
 * holding the request, and hands it to the page, which stores it for the person's own agent.
 */
const agentLine = keymap({
  Enter: (state, dispatch) => {
    const { $from, empty } = state.selection;
    const block = $from.parent;
    if (!empty || block.type !== paragraph || askAgent === null) return false;
    const asked = /^@agent\s+(\S[\s\S]*)$/i.exec(block.textContent)?.[1]?.trim();
    if (asked === undefined || block.childCount !== 1) return false;
    if (dispatch) {
      const id = newId();
      const pending = need(nodes["pending"], "pending").create({ id, intent: asked.slice(0, 500) });
      const at = $from.before();
      const tr = state.tr.replaceWith(at, at + block.nodeSize, [
        pending,
        paragraph.create({ id: newId() }),
      ]);
      tr.setSelection(TextSelection.near(tr.doc.resolve(at + pending.nodeSize + 1)));
      dispatch(tr.scrollIntoView());
      askAgent({ block: id, text: asked });
    }
    return true;
  },
});

/** What a reader would call a block with no words: its kind. */
const kindLabels: Record<string, string> = {
  image: "Picture",
  attachment: "File",
  chart: "Chart",
  diagram: "Diagram",
  horizontal_rule: "Divider",
  toc: "Table of contents",
  table: "Table",
};

function anchorsOf(doc: Node): DecorationSet {
  const out: Decoration[] = [];
  doc.descendants((node, pos) => {
    const id = node.attrs["id"];
    if (typeof id !== "string" || !node.isBlock) return true;
    const words = node.textContent.replace(/\s+/g, " ").trim();
    const label = words === "" ? (kindLabels[node.type.name] ?? "Block") : words.slice(0, 80);
    out.push(
      Decoration.node(pos, pos + node.nodeSize, {
        "data-bricole-anchor": id,
        "data-bricole-label": label,
      }),
    );
    return true;
  });
  return DecorationSet.create(doc, out);
}

/**
 * Every block's id as the platform's comment anchor: a comment on words or on a
 * whole block hangs on the block's id, whose words the shell quotes. Only the page's view
 * carries the attributes; stored blocks and exports do not.
 */
const anchorsKey = new PluginKey<DecorationSet>("commentAnchors");
const commentAnchors = new Plugin<DecorationSet>({
  key: anchorsKey,
  state: {
    init: (_, state) => anchorsOf(state.doc),
    apply: (tr, set) => (tr.docChanged ? anchorsOf(tr.doc) : set),
  },
  props: { decorations: (state): DecorationSet | undefined => anchorsKey.getState(state) },
});

export function plugins(showMenu: (menu: MenuState | null) => void): Plugin[] {
  return [
    blockMenu(showMenu),
    chipMenu(showMenu),
    agentLine,
    markdownShortcuts,
    editingKeys,
    keymap(baseKeymap),
    history(),
    blockIds,
    commentAnchors,
    hint,
    links,
    uploads,
    markdownPaste,
    dragHandle,
    dropCursor({ class: "drop-cursor", width: 2 }),
    gapCursor(),
    columnResizing({ View: FramedTable }),
    tableEditing(),
    contentsRefresh,
    sourceEditing,
  ];
}
