// The slash menu, ported from Margin's reader (blockMenu.ts at 200479f, MIT) and extended to every
// block this document has. Only a slash at the start of an otherwise empty paragraph opens it; a
// slash in prose, a code block or a URL stays literal. Typing after the slash filters the list.
import { Plugin } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import { linkArtifact } from "./chipMenu";
import { type MenuState, menuId } from "./menu";
import { type BlockKind, turnInto } from "./commands";
import { suggestingOn } from "./suggesting";
import { pickFiles } from "./uploads";

/** A block to make, files to pick and upload (a picture only, or any file), or an artifact to link. */
type Make = BlockKind | { kind: "pick"; pictures: boolean } | { kind: "artifact" };
export type Entry = { label: string; icon: string; keywords: string; kind: Make };

const blocks: readonly Entry[] = [
  {
    label: "Text",
    icon: "text",
    keywords: "paragraph plain",
    kind: { kind: "text", type: "paragraph" },
  },
  { label: "Heading 1", icon: "h1", keywords: "title h1", kind: { kind: "heading", level: 1 } },
  { label: "Heading 2", icon: "h2", keywords: "h2 section", kind: { kind: "heading", level: 2 } },
  {
    label: "Heading 3",
    icon: "h3",
    keywords: "h3 subheading",
    kind: { kind: "heading", level: 3 },
  },
  {
    label: "Bullet list",
    icon: "bullets",
    keywords: "unordered ul",
    kind: { kind: "list", type: "bullet_list" },
  },
  {
    label: "Numbered list",
    icon: "numbers",
    keywords: "ordered ol",
    kind: { kind: "list", type: "ordered_list" },
  },
  {
    label: "Check list",
    icon: "checks",
    keywords: "todo task checkbox",
    kind: { kind: "list", type: "check_list" },
  },
  {
    label: "Table",
    icon: "table",
    keywords: "grid rows columns",
    kind: { kind: "insert", type: "table" },
  },
  {
    label: "Callout",
    icon: "callout",
    keywords: "note tip warning highlight",
    kind: { kind: "wrap", type: "callout" },
  },
  {
    label: "Toggle",
    icon: "toggle",
    keywords: "collapse details fold",
    kind: { kind: "wrap", type: "toggle" },
  },
  {
    label: "Quote",
    icon: "quote",
    keywords: "blockquote",
    kind: { kind: "wrap", type: "blockquote" },
  },
  { label: "Code block", icon: "code", keywords: "pre snippet", kind: { kind: "code" } },
  {
    label: "Divider",
    icon: "divider",
    keywords: "rule line hr separator",
    kind: { kind: "insert", type: "horizontal_rule" },
  },
  {
    label: "Agent instructions",
    icon: "instructions",
    keywords: "agent ai instructions rules guide",
    kind: { kind: "wrap", type: "instructions" },
  },
  {
    label: "Table of contents",
    icon: "toc",
    keywords: "toc outline",
    kind: { kind: "insert", type: "toc" },
  },
  {
    label: "Image",
    icon: "image",
    keywords: "picture photo upload figure",
    kind: { kind: "pick", pictures: true },
  },
  {
    label: "File",
    icon: "file",
    keywords: "attachment upload download pdf",
    kind: { kind: "pick", pictures: false },
  },
  { label: "Chart", icon: "chart", keywords: "graph bar line plot data", kind: { kind: "chart" } },
  {
    label: "Diagram",
    icon: "diagram",
    keywords: "mermaid flowchart sequence flow",
    kind: { kind: "diagram" },
  },
  {
    label: "Formula",
    icon: "formula",
    keywords: "latex math equation katex",
    kind: { kind: "code", language: "latex" },
  },
  {
    label: "CSV",
    icon: "csv",
    keywords: "grid spreadsheet data comma",
    kind: { kind: "code", language: "csv" },
  },
  {
    label: "Markdown",
    icon: "markdown",
    keywords: "rendered exhibit md",
    kind: { kind: "code", language: "markdown" },
  },
  {
    label: "Prompt",
    icon: "prompt",
    keywords: "request copy ai chat",
    kind: { kind: "code", language: "prompt" },
  },
  {
    label: "Date",
    icon: "date",
    keywords: "day calendar when",
    kind: { kind: "chip", type: "date" },
  },
  {
    label: "Dropdown",
    icon: "dropdown",
    keywords: "status select choice options",
    kind: { kind: "chip", type: "dropdown" },
  },
  {
    label: "Artifact link",
    icon: "artifact",
    keywords: "link another artifact page document bricole",
    kind: { kind: "artifact" },
  },
];

export function blockMenu(show: (menu: MenuState | null) => void) {
  let selected = 0;
  let matches: readonly Entry[] = blocks;
  let previous = "";
  let dismissed = false;
  let open = false;

  function insert(view: EditorView, entry: Entry | undefined) {
    if (entry === undefined) return;
    const { $from } = view.state.selection;
    // Clear the "/query" first, then turn the now empty paragraph into the block.
    view.dispatch(view.state.tr.delete($from.start(), $from.end()));
    if (entry.kind.kind === "pick") pickFiles(view, entry.kind.pictures);
    else if (entry.kind.kind === "artifact") linkArtifact(view);
    else turnInto(entry.kind)(view.state, view.dispatch, view);
    view.focus();
  }
  function hide(view: EditorView) {
    if (!open) return;
    open = false;
    show(null);
    view.dom.removeAttribute("aria-activedescendant");
    view.dom.removeAttribute("aria-controls");
  }
  function update(view: EditorView) {
    const { $from, empty } = view.state.selection;
    const match =
      empty &&
      view.editable &&
      !suggestingOn() &&
      view.hasFocus() &&
      $from.parent.type.name === "paragraph" &&
      $from.parentOffset === $from.parent.content.size &&
      /^\/([a-z0-9 ]*)$/i.exec($from.parent.textContent);
    if (!match) {
      previous = "";
      dismissed = false;
      hide(view);
      return;
    }
    const query = (match[1] ?? "").toLowerCase().trim();
    const key = `${$from.start()}:${query}`;
    if (previous !== key) {
      selected = 0;
      dismissed = false;
      previous = key;
    }
    matches = blocks.filter((b) => `${b.label} ${b.keywords}`.toLowerCase().includes(query));
    if (dismissed || !matches.length) {
      hide(view);
      return;
    }
    open = true;
    const caret = view.coordsAtPos($from.pos);
    view.dom.setAttribute("aria-controls", menuId);
    view.dom.setAttribute("aria-activedescendant", `${menuId}-${selected}`);
    show({
      entries: matches,
      selected,
      left: caret.left,
      top: caret.top,
      bottom: caret.bottom,
      choose: (index) => insert(view, matches[index]),
    });
  }
  return new Plugin({
    view(view) {
      const reposition = () => update(view);
      window.addEventListener("resize", reposition);
      window.addEventListener("scroll", reposition, true);
      return {
        update,
        destroy() {
          hide(view);
          window.removeEventListener("resize", reposition);
          window.removeEventListener("scroll", reposition, true);
        },
      };
    },
    props: {
      handleDOMEvents: {
        blur: (view) => {
          hide(view);
          return false;
        },
      },
      handleKeyDown(view, event) {
        if (!open || event.isComposing) return false;
        if (event.key === "Escape") {
          dismissed = true;
          hide(view);
          return true;
        }
        if (event.key === "Enter" || event.key === "Tab") {
          insert(view, matches[selected]);
          return true;
        }
        if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return false;
        selected =
          (selected + (event.key === "ArrowDown" ? 1 : -1) + matches.length) % matches.length;
        update(view);
        return true;
      },
    },
  });
}
