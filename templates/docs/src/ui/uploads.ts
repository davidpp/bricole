// Files into the document: picked from the slash menu, pasted or dropped. Each upload holds its
// place with a widget showing its progress, mapped through every edit, so the block lands where the
// person put it even while others type, and in the tab it started in even after the page moved to
// another. A picture becomes an image block, anything else an attachment, with a paragraph after
// it to type on; a failure stays in place, said plainly, until dismissed.
import type { Node } from "prosemirror-model";
import { type EditorState, Plugin, PluginKey, type Transaction } from "prosemirror-state";
import { Decoration, DecorationSet, type EditorView } from "prosemirror-view";
import { newId, schema } from "../doc/schema";
import { placeBlock } from "./commands";
import { type FileMeta, upload } from "./files";

type Spec = { upload: string };
type Meta = { add: { id: string; pos: number } } | { remove: string };

const key = new PluginKey<DecorationSet>("uploads");
/** The widgets' elements by upload, so progress updates them in place. */
const widgets = new Map<string, HTMLElement>();
const pictures = ["image/png", "image/jpeg", "image/gif", "image/webp"];

/**
 * The page's tabs, for an upload that lands after the page moved to another tab, or while Versions
 * replaced the editor: its placeholder is still in the state of the tab it started in. Versions
 * mounts the same views with none of it set.
 */
export type UploadTabs = {
  /** Every tab's state, the open one included. */
  states(): Iterable<[string, EditorState]>;
  /**
   * Applies a person's edit to a tab, as the editor would, and to the editor shown now if it shows
   * that tab; false if it was not applied.
   */
  edit(tab: string, tr: Transaction): boolean;
  /** Says something about an upload that has no place left on the page to say it. */
  tell(message: string): void;
};
let tabs: UploadTabs | null = null;
export function setUploadTabs(next: UploadTabs | null): void {
  tabs = next;
}

export const uploads = new Plugin<DecorationSet>({
  key,
  state: {
    init: () => DecorationSet.empty,
    apply(tr, set) {
      let next = set.map(tr.mapping, tr.doc);
      const meta = tr.getMeta(key) as Meta | undefined;
      if (meta && "add" in meta) {
        const { id, pos } = meta.add;
        const box = widgets.get(id);
        if (box)
          next = next.add(tr.doc, [
            Decoration.widget(pos, box, {
              upload: id,
              side: widgets.size,
              ignoreSelection: true,
            }),
          ]);
      } else if (meta && "remove" in meta)
        next = next.remove(
          next.find(undefined, undefined, (spec) => (spec as Spec).upload === meta.remove),
        );
      return next;
    },
  },
  props: {
    decorations: (state) => key.getState(state),
    handlePaste(view, event) {
      const data = event.clipboardData;
      const files = [...(data?.files ?? [])];
      // Text that came with a picture (a copy from a word processor) is pasted as text.
      if (!view.editable || files.length === 0 || (data?.getData("text/plain") ?? "") !== "")
        return false;
      event.preventDefault();
      insertFiles(view, files, view.state.selection.from);
      return true;
    },
    handleDrop(view, event, _slice, moved) {
      const files = [...(event.dataTransfer?.files ?? [])];
      if (moved || !view.editable || files.length === 0) return false;
      event.preventDefault();
      const at = view.posAtCoords({ left: event.clientX, top: event.clientY });
      insertFiles(view, files, at?.pos ?? view.state.selection.from);
      return true;
    },
  },
});

/** Where a block goes for the caret at `pos`: in place of an empty paragraph, or after its block. */
function blockPlace(state: EditorState, pos: number): number {
  const $pos = state.doc.resolve(Math.min(pos, state.doc.content.size));
  for (let depth = $pos.depth; depth > 0; depth--)
    if ($pos.node(depth).isTextblock) {
      const block = $pos.node(depth);
      return block.type.name === "paragraph" && block.content.size === 0
        ? $pos.before(depth)
        : $pos.after(depth);
    }
  return $pos.pos;
}

/** The block a stored file becomes. */
function blockFor(meta: FileMeta): Node {
  const node = pictures.includes(meta.type)
    ? schema.nodes["image"]!.create({ id: newId(), file: meta.file, alt: "", caption: "" })
    : schema.nodes["attachment"]!.create({
        id: newId(),
        file: meta.file,
        name: meta.name.slice(0, 200) || "file",
        size: meta.size,
      });
  node.check();
  return node;
}

function widget(id: string, name: string): HTMLElement {
  const box = document.createElement("div");
  box.className = "upload";
  box.contentEditable = "false";
  box.setAttribute("role", "status");
  const words = document.createElement("span");
  words.className = "upload-words";
  words.textContent = `Uploading ${name}…`;
  const bar = document.createElement("progress");
  bar.max = 1;
  bar.setAttribute("aria-label", `Uploading ${name}`);
  box.append(words, bar);
  widgets.set(id, box);
  return box;
}

function failed(view: EditorView, id: string, message: string) {
  const box = widgets.get(id);
  if (!box) return;
  box.dataset["state"] = "failed";
  box.setAttribute("role", "alert");
  const words = document.createElement("span");
  words.className = "upload-words";
  words.textContent = message;
  const dismiss = document.createElement("button");
  dismiss.type = "button";
  dismiss.className = "bar-button";
  dismiss.textContent = "Dismiss";
  dismiss.addEventListener("mousedown", (event) => event.preventDefault());
  dismiss.addEventListener("click", () => done(view, id));
  box.replaceChildren(words, dismiss);
}

function done(view: EditorView, id: string) {
  widgets.delete(id);
  const held = holder(view, id);
  if (held) apply(view, held, held.state.tr.setMeta(key, { remove: id } satisfies Meta));
}

const placeholder = (state: EditorState, id: string) =>
  key.getState(state)?.find(undefined, undefined, (spec) => (spec as Spec).upload === id)[0]?.from;

/**
 * The state that holds upload `id`'s placeholder and where it is: the open tab's or another's. A
 * view Versions destroyed (or one since replaced) leaves the placeholder in its tab's state.
 */
type Held = { tab: string | null; state: EditorState; at: number };
function holder(view: EditorView, id: string): Held | null {
  const open = view.isDestroyed ? undefined : placeholder(view.state, id);
  if (open !== undefined) return { tab: null, state: view.state, at: open };
  for (const [tab, state] of tabs?.states() ?? []) {
    const at = placeholder(state, id);
    if (at !== undefined) return { tab, state, at };
  }
  return null;
}

/** Applies `tr`, made from `held.state`, to the tab that holds it; false if the edit was refused. */
function apply(view: EditorView, held: Held, tr: Transaction): boolean {
  if (held.tab === null) {
    const before = view.state;
    view.dispatch(tr);
    return view.state !== before;
  }
  return tabs?.edit(held.tab, tr) ?? false;
}

/** Uploads each file and puts its block where `pos` was, wherever that is by the time it lands. */
export function insertFiles(view: EditorView, files: readonly File[], pos: number): void {
  const place = blockPlace(view.state, pos);
  for (const file of files) {
    const id = newId();
    const box = widget(id, file.name);
    view.dispatch(view.state.tr.setMeta(key, { add: { id, pos: place } } satisfies Meta));
    const bar = box.querySelector("progress");
    upload(file, (fraction) => {
      if (bar) bar.value = fraction;
    }).then(
      (meta) => {
        const held = holder(view, id);
        // Gone with its tab, or removed with the words around it: the file is stored, its block is not.
        if (held === null) {
          widgets.delete(id);
          tabs?.tell(
            `${file.name} was uploaded but not placed: the place it was going is no longer in the document.`,
          );
          return;
        }
        const tr = placeBlock(
          held.state.tr.setMeta(key, { remove: id } satisfies Meta),
          held.at,
          blockFor(meta),
        );
        if (apply(view, held, tr)) widgets.delete(id);
        else failed(view, id, `${file.name} was uploaded but not placed here.`);
      },
      (error: unknown) =>
        failed(
          view,
          id,
          `${file.name} was not uploaded: ${error instanceof Error ? error.message : String(error)}`,
        ),
    );
  }
}

/** Asks for files with the system's picker, then uploads them at the caret. */
export function pickFiles(view: EditorView, pictureOnly: boolean): void {
  const input = document.createElement("input");
  input.type = "file";
  input.multiple = true;
  if (pictureOnly) input.accept = pictures.join(",");
  const at = view.state.selection.from;
  input.addEventListener("change", () => {
    const files = [...(input.files ?? [])];
    if (files.length > 0) insertFiles(view, files, at);
  });
  input.click();
}
