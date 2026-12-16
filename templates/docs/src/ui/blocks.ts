// The views of the rich blocks and the chips: pictures, attachments, charts, Mermaid diagrams, the
// code block's exhibits (formula, CSV grid, rendered Markdown, prompt) and the inline chips. Each
// draws in Read, Write and Versions alike; whatever depends on the mode is CSS on
// `.prose[contenteditable]` or a check of `view.editable` when it is used, because switching modes
// does not redraw a view. Every change a control makes is a transaction, so collaboration carries it.
// Only app code's own output is set as markup: KaTeX's, Mermaid's (strict), renderChart's and
// bodyHtml's. Everything a writer or an uploader typed is text.
import type KaTeX from "katex";
import type MermaidApi from "mermaid";
import type { Node } from "prosemirror-model";
import { DOMSerializer } from "prosemirror-model";
import { NodeSelection, Plugin, TextSelection } from "prosemirror-state";
import { Decoration, DecorationSet, type EditorView, type NodeView } from "prosemirror-view";
import {
  type ChartDefinition,
  type ChartSources,
  chartRows,
  checkChart,
  renderChart,
} from "../doc/chart";
import { csvWidth, maxColumns, type Row } from "../doc/csv";
import { csvTable, exhibitOf, maxGridRows, type Exhibit } from "../doc/exhibits";
import { bodyHtml } from "../doc/export";
import { fromMarkdown } from "../doc/markdown";
import { maxChipText, schema } from "../doc/schema";
import {
  chooseOption,
  columnDropdowns,
  type Crop,
  fitCrop,
  minCrop,
  sharedOptions,
} from "./commands";
import { type FileMeta, fileMeta, fileText, fileUrl, formatSize } from "./files";

// ---------------------------------------------------------------------------------------------
// What the views need from the page. Versions mounts the same views with none of it set, so each
// use degrades: a tab chip that cannot open its tab is a plain chip.

export type PageTab = { id: string; title: string };
export type PagePerson = { id: string; label: string };
/** Other artifacts to link, as last listed, or why none could be: the page must be allowed to list. */
export type PageArtifacts = {
  list: readonly { id: string; title: string }[];
  refusal: string | null;
  /** False until the first listing answered. */
  listed: boolean;
};
type PageContext = {
  tabs(): readonly PageTab[];
  openTab(id: string): void;
  /** Who has access, for the `@` menu; none for a share link's visitor. */
  people(): readonly PagePerson[];
  artifacts(): PageArtifacts;
  /** Lists the artifacts again, for a menu that just opened. */
  loadArtifacts(): Promise<void>;
};
let page: PageContext | null = null;
export const pageContext = () => page;
/** Tab chips on the page, redrawn when the tabs change so they show each tab's title now. */
const tabChips = new Set<TabLinkView>();
export function setPageContext(next: PageContext | null): void {
  page = next;
  for (const chip of tabChips) chip.refresh();
}

let linkTo: (ref: string) => string | undefined = () => undefined;
/** Set once connected, before the page draws: the SDK's `linkTo`, which knows the host's origin. */
export function setArtifactLinks(next: (ref: string) => string | undefined): void {
  linkTo = next;
}

/**
 * Where another artifact opens: its page on the host, or undefined for anything that is not a
 * reference under the SDK's rule, such as an older document's looser id, whose chip does not open.
 */
export function artifactUrl(ref: string): string | undefined {
  return linkTo(ref);
}

const svgIcon = (paths: string, size = 14) =>
  `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
export const icons = {
  paperclip: svgIcon(
    '<path d="m16 6-8.414 8.586a2 2 0 0 0 2.829 2.829l8.414-8.586a4 4 0 1 0-5.657-5.657l-8.379 8.551a6 6 0 1 0 8.485 8.485l8.379-8.551"/>',
    18,
  ),
  download: svgIcon(
    '<path d="M12 15V3"/><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/>',
  ),
  chevron: svgIcon('<path d="m6 9 6 6 6-6"/>', 12),
  copy: svgIcon(
    '<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
  ),
  table: svgIcon(
    '<path d="M12 3v18"/><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M3 9h18"/><path d="M3 15h18"/>',
  ),
  page: svgIcon(
    '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/>',
    12,
  ),
  out: svgIcon('<path d="M7 7h10v10"/><path d="M7 17 17 7"/>', 12),
  artifact: svgIcon(
    '<rect x="2" y="4" width="20" height="16" rx="2"/><path d="M10 4v4"/><path d="M2 8h20"/><path d="M6 4v4"/>',
    12,
  ),
};

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const made = document.createElement(tag);
  if (className) made.className = className;
  if (text !== undefined) made.textContent = text;
  return made;
}

/** A control inside a view: it never moves the editor's selection. */
function control(label: string, html: string, onClick: (event: MouseEvent) => void) {
  const button = element("button", "figure-control");
  button.type = "button";
  button.contentEditable = "false";
  button.innerHTML = html;
  button.append(element("span", "", label));
  button.addEventListener("mousedown", (event) => event.preventDefault());
  button.addEventListener("click", onClick);
  return button;
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // A frame may be denied the clipboard API; a copy command inside the click still works.
    const field = element("textarea");
    field.value = text;
    field.setAttribute("readonly", "");
    field.style.position = "fixed";
    field.style.opacity = "0";
    document.body.append(field);
    field.select();
    const done = document.execCommand("copy");
    field.remove();
    return done;
  }
}

/** A figure's width and alignment, as the schema holds them, on its element. */
function placeFigure(dom: HTMLElement, node: Node) {
  const width = node.attrs["width"] as number | null;
  dom.style.width = width === null ? "" : `${width}%`;
  dom.dataset["sized"] = String(width !== null);
  const align = node.attrs["align"] as string | null;
  if (align === null) delete dom.dataset["align"];
  else dom.dataset["align"] = align;
  dom.id = String(node.attrs["id"] ?? "");
}

function caption(figcaption: HTMLElement, node: Node) {
  const text = String(node.attrs["caption"] ?? "");
  figcaption.textContent = text;
  figcaption.hidden = text === "";
}

// ---------------------------------------------------------------------------------------------
// Picture

/** A crop being drawn over a picture: the toolbar moves, resets, keeps or drops it. */
export type CropSession = {
  /** Moves the draft by `dx`, `dy`, or with `resize` grows its far edges, in fractions of the picture. */
  nudge(dx: number, dy: number, resize: boolean): void;
  /** Back to the whole picture. */
  reset(): void;
  /** The crop to store (null for the whole picture), and the picture drawn as stored again. */
  finish(): Crop | null;
  /** The picture drawn as stored again, the draft dropped. */
  cancel(): void;
};

const imageViews = new WeakMap<HTMLElement, ImageView>();

/**
 * Starts drawing a crop over the picture at `pos`, from the one it has; `moved` hears each frame
 * it is moved or resized to, by drag or key. Null if the picture isn't shown.
 */
export function cropImage(
  view: EditorView,
  pos: number,
  moved: (frame: Crop) => void,
): CropSession | null {
  const dom = view.nodeDOM(pos);
  const image = dom instanceof HTMLElement ? imageViews.get(dom) : undefined;
  return image?.startCrop(moved) ?? null;
}

/** Which edges a handle moves: west, east, north, south; "" moves the whole frame. */
const handles = ["nw", "n", "ne", "e", "se", "s", "sw", "w"] as const;

class ImageView implements NodeView {
  dom: HTMLElement;
  private frame = element("div", "image-frame");
  private img = element("img");
  private missing = element("p", "figure-missing");
  private figcaption = element("figcaption");
  private node: Node;
  /** The crop being drawn, over the whole picture, while the toolbar's Crop is on. */
  private draft: Crop | null = null;
  private box: HTMLElement | null = null;
  private moved: ((frame: Crop) => void) | null = null;
  constructor(node: Node) {
    this.node = node;
    this.dom = element("figure", "figure image");
    imageViews.set(this.dom, this);
    this.img.decoding = "async";
    this.img.loading = "lazy";
    this.img.draggable = false;
    this.img.addEventListener("load", () => this.crop());
    this.img.addEventListener("error", () => {
      this.frame.hidden = true;
      this.missing.hidden = false;
    });
    this.missing.hidden = true;
    this.frame.append(this.img);
    this.dom.append(this.frame, this.missing, this.figcaption);
    this.sync(null);
  }
  private sync(previous: Node | null) {
    const node = this.node;
    placeFigure(this.dom, node);
    const file = String(node.attrs["file"] ?? "");
    if (previous?.attrs["file"] !== file) {
      this.frame.hidden = false;
      this.missing.hidden = true;
      this.img.src = fileUrl(file);
    }
    const alt = String(node.attrs["alt"] ?? "");
    this.img.alt = alt;
    this.missing.textContent = alt
      ? `This picture could not be shown: ${alt}`
      : "This picture could not be shown.";
    caption(this.figcaption, node);
    this.crop();
  }
  /**
   * A crop keeps a part of the picture: the frame takes that part's shape and the rest overflows.
   * While a crop is drawn, the whole picture shows under it.
   */
  private crop() {
    const crop = this.draft === null ? (this.node.attrs["crop"] as Crop | null) : null;
    const { naturalWidth: width, naturalHeight: height } = this.img;
    const style = this.img.style;
    if (crop === null || !width || !height) {
      this.frame.style.aspectRatio = "";
      style.width = style.marginLeft = style.marginTop = "";
      this.dom.dataset["cropped"] = "false";
      return;
    }
    this.dom.dataset["cropped"] = "true";
    this.frame.style.aspectRatio = String((crop.w * width) / (crop.h * height));
    style.width = `${100 / crop.w}%`;
    style.marginLeft = `${(-crop.x / crop.w) * 100}%`;
    // A vertical margin in percent is of the frame's width too.
    style.marginTop = `${((-crop.y * height) / (crop.w * width)) * 100}%`;
  }
  startCrop(moved: (frame: Crop) => void): CropSession {
    this.moved = moved;
    this.draft = (this.node.attrs["crop"] as Crop | null) ?? { x: 0, y: 0, w: 1, h: 1 };
    const box = element("div", "crop-box");
    box.setAttribute("aria-hidden", "true");
    for (const handle of handles) {
      const grip = element("span", "crop-handle");
      grip.dataset["handle"] = handle;
      box.append(grip);
    }
    box.addEventListener("pointerdown", (event) => this.drag(event));
    // The editor keeps focus, and its selection on this picture, while the frame is dragged.
    box.addEventListener("mousedown", (event) => event.preventDefault());
    this.box = box;
    this.frame.append(box);
    this.dom.dataset["cropping"] = "true";
    this.crop();
    this.drawBox();
    const end = () => {
      this.box?.remove();
      this.box = null;
      this.draft = null;
      this.moved = null;
      delete this.dom.dataset["cropping"];
      this.crop();
    };
    return {
      nudge: (dx, dy, resize) => {
        const d = this.draft;
        if (d === null) return;
        this.setDraft(
          resize
            ? { ...d, w: Math.min(1 - d.x, d.w + dx), h: Math.min(1 - d.y, d.h + dy) }
            : { ...d, x: d.x + dx, y: d.y + dy },
        );
      },
      reset: () => this.setDraft({ x: 0, y: 0, w: 1, h: 1 }),
      finish: () => {
        const kept = this.draft === null ? null : fitCrop(this.draft);
        end();
        return kept;
      },
      cancel: end,
    };
  }
  private setDraft(next: Crop) {
    const before = this.draft;
    this.draft = fitCrop(next) ?? { x: 0, y: 0, w: 1, h: 1 };
    this.drawBox();
    if (JSON.stringify(before) !== JSON.stringify(this.draft)) this.moved?.(this.draft);
  }
  private drawBox() {
    const d = this.draft;
    if (this.box === null || d === null) return;
    Object.assign(this.box.style, {
      left: `${d.x * 100}%`,
      top: `${d.y * 100}%`,
      width: `${d.w * 100}%`,
      height: `${d.h * 100}%`,
    });
  }
  /** Drags the frame, or the edges its handle names, following the pointer. */
  private drag(event: PointerEvent) {
    const start = this.draft;
    const target = event.currentTarget as HTMLElement;
    if (start === null || event.button !== 0) return;
    event.preventDefault();
    const handle = (event.target as HTMLElement).dataset["handle"] ?? "";
    const area = this.frame.getBoundingClientRect();
    target.setPointerCapture(event.pointerId);
    const move = (moved: PointerEvent) => {
      const dx = (moved.clientX - event.clientX) / area.width;
      const dy = (moved.clientY - event.clientY) / area.height;
      if (handle === "") {
        this.setDraft({ ...start, x: start.x + dx, y: start.y + dy });
        return;
      }
      // Each edge the handle names follows the pointer; the opposite edge stays put.
      let left = start.x;
      let top = start.y;
      let right = start.x + start.w;
      let bottom = start.y + start.h;
      if (handle.includes("w")) left = Math.min(right - minCrop, Math.max(0, left + dx));
      if (handle.includes("e")) right = Math.max(left + minCrop, Math.min(1, right + dx));
      if (handle.includes("n")) top = Math.min(bottom - minCrop, Math.max(0, top + dy));
      if (handle.includes("s")) bottom = Math.max(top + minCrop, Math.min(1, bottom + dy));
      this.setDraft({ x: left, y: top, w: right - left, h: bottom - top });
    };
    const stop = () => {
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", stop);
      target.removeEventListener("pointercancel", stop);
      target.removeEventListener("lostpointercapture", stop);
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", stop);
    target.addEventListener("pointercancel", stop);
    target.addEventListener("lostpointercapture", stop);
  }
  update(node: Node) {
    if (node.type !== this.node.type) return false;
    const previous = this.node;
    this.node = node;
    this.sync(previous);
    return true;
  }
  stopEvent(event: Event) {
    return (
      this.box !== null &&
      event.target instanceof globalThis.Node &&
      this.box.contains(event.target)
    );
  }
  ignoreMutation() {
    return true;
  }
  destroy() {
    imageViews.delete(this.dom);
  }
}

// ---------------------------------------------------------------------------------------------
// Attachment

class AttachmentView implements NodeView {
  dom: HTMLElement;
  private name = element("span", "attachment-name");
  private size = element("span", "attachment-size");
  private link = element("a", "attachment-download");
  private node: Node;
  constructor(node: Node) {
    this.node = node;
    this.dom = element("div", "attachment");
    this.dom.contentEditable = "false";
    const icon = element("span", "attachment-icon");
    icon.innerHTML = icons.paperclip;
    const words = element("span", "attachment-words");
    words.append(this.name, this.size);
    this.link.innerHTML = icons.download;
    this.link.append(element("span", "", "Download"));
    this.dom.append(icon, words, this.link);
    this.sync();
  }
  private sync() {
    const node = this.node;
    this.dom.id = String(node.attrs["id"] ?? "");
    const name = String(node.attrs["name"]);
    this.name.textContent = name;
    this.size.textContent = formatSize(Number(node.attrs["size"]));
    this.link.href = fileUrl(String(node.attrs["file"] ?? ""));
    this.link.download = name;
    this.link.setAttribute("aria-label", `Download ${name}`);
  }
  update(node: Node) {
    if (node.type !== this.node.type) return false;
    this.node = node;
    this.sync();
    return true;
  }
  /** The download link is the reader's, in Write mode too. */
  stopEvent(event: Event) {
    return event.target instanceof Element && this.link.contains(event.target);
  }
  ignoreMutation() {
    return true;
  }
}

// ---------------------------------------------------------------------------------------------
// Chart

/** A piece of an anchor key: no whitespace or control characters, at most 40 characters. */
const keyPart = (text: string) => text.replace(/[\s\p{Cc}]+/gu, "_").slice(0, 40) || "_";

/**
 * Each bar and point of a drawn chart as its own comment anchor: the block, the series and the
 * place on x, so a comment stays on the same mark when the chart is drawn again, and a reader
 * comments on one value the way they would on a word.
 */
function markAnchors(drawing: HTMLElement, block: string): void {
  for (const mark of drawing.querySelectorAll<SVGElement>("[data-series][data-x]")) {
    const series = mark.dataset["series"] ?? "";
    const at = mark.dataset["x"] ?? "";
    mark.setAttribute("data-bricole-anchor", `${block}~${keyPart(series)}~${keyPart(at)}`);
    mark.setAttribute(
      "data-bricole-label",
      mark.querySelector("title")?.textContent ?? `${series}, ${at}`,
    );
  }
}

/** The files a chart's sources read. */
const chartFiles = (sources: ChartSources | null): string[] =>
  Object.values(sources ?? {}).flatMap((source) =>
    source && source.kind === "file" && typeof source.file === "string" ? [source.file] : [],
  );

class ChartView implements NodeView {
  dom: HTMLElement;
  private drawing = element("div", "chart-drawing");
  private figcaption = element("figcaption");
  private provenance = element("p", "chart-provenance");
  private node: Node;
  private rows: { rows: Row[]; cited: Record<string, Row[]> } | null = null;
  private files = new Map<string, FileMeta>();
  private drawn = 0;
  constructor(node: Node) {
    this.node = node;
    this.dom = element("figure", "figure chart");
    this.drawing.setAttribute("role", "img");
    const foot = element("div", "chart-foot");
    foot.contentEditable = "false";
    foot.append(
      this.provenance,
      control("View data", icons.table, () => this.showData()),
    );
    this.dom.append(this.drawing, this.figcaption, foot);
    this.sync(null);
  }
  private sync(previous: Node | null) {
    const node = this.node;
    placeFigure(this.dom, node);
    caption(this.figcaption, node);
    if (
      previous === null ||
      previous.attrs["definition"] !== node.attrs["definition"] ||
      previous.attrs["sources"] !== node.attrs["sources"]
    )
      void this.draw();
  }
  private async draw() {
    const draw = ++this.drawn;
    const definition = this.node.attrs["definition"] as ChartDefinition | null;
    const sources = this.node.attrs["sources"] as ChartSources | null;
    const files = chartFiles(sources);
    const texts = new Map<string, string | undefined>();
    if (files.length > 0) {
      this.dom.dataset["state"] = "loading";
      await Promise.all(
        files.map(async (file) => {
          texts.set(file, await fileText(file));
          const meta = await fileMeta(file);
          if (meta) this.files.set(file, meta);
        }),
      );
      if (draw !== this.drawn) return;
    }
    this.describeSources(sources);
    if (definition === null || sources === null) {
      this.problem("This chart has no definition yet.");
      return;
    }
    // The schema takes any object as a definition; only one this grammar accepts is drawn.
    const invalid = checkChart(definition, sources);
    if (invalid !== undefined) {
      this.problem(`This chart cannot be drawn: ${invalid}`);
      return;
    }
    let svg: string;
    try {
      const read = chartRows(definition, sources, (file) => texts.get(file));
      if ("problem" in read) {
        this.problem(read.problem);
        return;
      }
      this.rows = read;
      svg = renderChart(definition, read.rows, { colors: "css", cited: read.cited });
    } catch {
      this.problem("This chart could not be drawn.");
      return;
    }
    this.drawing.innerHTML = svg;
    markAnchors(this.drawing, String(this.node.attrs["id"]));
    const title = definition.title ?? "Chart";
    this.drawing.setAttribute("aria-label", `${title}. View data lists its rows.`);
    this.dom.dataset["state"] = "drawn";
  }
  private problem(text: string) {
    this.rows = null;
    this.drawing.replaceChildren(element("p", "figure-missing", text));
    this.drawing.removeAttribute("aria-label");
    this.dom.dataset["state"] = "problem";
  }
  /** Where the rows came from: kept in the chart, or a file and what its uploader said of it. */
  private describeSources(sources: ChartSources | null) {
    const parts: (string | HTMLElement)[] = [];
    const files = chartFiles(sources);
    if (files.length === 0) parts.push("Rows kept in the chart");
    for (const file of files) {
      const meta = this.files.get(file);
      const name = element("a", "chart-file", meta?.name ?? "a file");
      name.href = fileUrl(file);
      name.download = meta?.name ?? "data.csv";
      parts.push(parts.length ? ", " : "From ", name);
      const origin = meta?.origin;
      if (origin && typeof origin["tool"] === "string") {
        const connector =
          typeof origin["connector"] === "string" ? ` in ${origin["connector"]}` : "";
        const claim = element(
          "span",
          "chart-origin",
          `, made with ${origin["tool"]}${connector}, as its uploader reports`,
        );
        if (origin["args"] !== undefined) claim.title = JSON.stringify(origin["args"], null, 2);
        parts.push(claim);
      }
    }
    this.provenance.replaceChildren(...parts);
  }
  private showData() {
    const definition = this.node.attrs["definition"] as ChartDefinition | null;
    const dialog = element("dialog", "data-dialog");
    dialog.setAttribute("closedby", "any");
    const heading = element(
      "h2",
      "",
      definition?.title ? `Data: ${definition.title}` : "Chart data",
    );
    heading.id = `data-${String(this.node.attrs["id"])}`;
    dialog.setAttribute("aria-labelledby", heading.id);
    const close = element("button", "bar-button", "Close");
    close.type = "button";
    close.addEventListener("click", () => dialog.close());
    const head = element("header");
    head.append(heading, close);
    dialog.append(head);
    const body = element("div", "data-body");
    if (this.rows === null)
      body.append(element("p", "figure-missing", "This chart has no rows to show."));
    else {
      const own = definition?.source ?? "";
      const names = [own, ...Object.keys(this.rows.cited).filter((name) => name !== own)];
      for (const name of names) {
        const rows = name === own ? this.rows.rows : (this.rows.cited[name] ?? []);
        if (names.length > 1) body.append(element("h3", "", name));
        body.append(rowsTable(rows));
      }
    }
    dialog.append(body);
    dialog.addEventListener("close", () => dialog.remove());
    // Light dismiss where closedby is not supported: a click on the backdrop hits the dialog itself.
    if (!("closedBy" in HTMLDialogElement.prototype))
      dialog.addEventListener("click", (event) => {
        if (event.target !== dialog) return;
        const box = dialog.getBoundingClientRect();
        const inside =
          box.top <= event.clientY &&
          event.clientY <= box.bottom &&
          box.left <= event.clientX &&
          event.clientX <= box.right;
        if (!inside) dialog.close();
      });
    document.body.append(dialog);
    dialog.showModal();
  }
  update(node: Node) {
    if (node.type !== this.node.type) return false;
    const previous = this.node;
    this.node = node;
    this.sync(previous);
    return true;
  }
  stopEvent(event: Event) {
    return (
      event.target instanceof Element && !!event.target.closest(".chart-foot a, .figure-control")
    );
  }
  ignoreMutation() {
    return true;
  }
}

function rowsTable(rows: readonly Row[]): HTMLElement {
  const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  const table = element("table");
  const head = table.createTHead().insertRow();
  for (const column of columns) {
    const cell = element("th", "", column);
    cell.scope = "col";
    head.append(cell);
  }
  const body = table.createTBody();
  for (const row of rows) {
    const line = body.insertRow();
    for (const column of columns) {
      const value = row[column];
      const cell = line.insertCell();
      cell.textContent = value === null || value === undefined ? "" : String(value);
      if (typeof value === "number") cell.className = "number";
    }
  }
  const frame = element("div", "data-table");
  frame.append(table);
  if (rows.length === 0) frame.append(element("p", "figure-missing", "No rows."));
  return frame;
}

// ---------------------------------------------------------------------------------------------
// Blocks whose text is a source: a Mermaid diagram and the code block's exhibits. The source shows
// while the caret is in it (`data-editing`, from the plugin below) and the drawing the rest of the
// time; a click on the drawing in Write mode puts the caret in the source.

function editSource(view: EditorView, getPos: () => number | undefined, node: () => Node) {
  return (event: MouseEvent) => {
    if (!view.editable || event.button !== 0) return;
    if (event.target instanceof Element && event.target.closest("a, button")) return;
    const pos = getPos();
    if (pos === undefined) return;
    event.preventDefault();
    const end = pos + 1 + node().content.size;
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, end)));
    view.focus();
  };
}

/** Marks the diagram or exhibit the caret is in, which shows its source. */
export const sourceEditing = new Plugin({
  props: {
    decorations(state) {
      const { $head } = state.selection;
      for (let depth = $head.depth; depth > 0; depth--) {
        const node = $head.node(depth);
        if (node.type.name === "diagram" || exhibitOf(node) !== undefined) {
          const pos = $head.before(depth);
          return DecorationSet.create(state.doc, [
            Decoration.node(pos, pos + node.nodeSize, { "data-editing": "true" }),
          ]);
        }
      }
      return null;
    },
  },
});

type Mermaid = typeof MermaidApi;
let mermaidLoad: Promise<Mermaid> | null = null;
let diagramCount = 0;
/** Asked for on first use, so the module loads where there is no window, as under bun test. */
let darkQuery: MediaQueryList | null = null;
const dark = () => (darkQuery ??= matchMedia("(prefers-color-scheme: dark)"));

/**
 * A token's colour as rgb(): Mermaid computes with colours, not variables, and its colour library
 * reads neither light-dark() nor the oklab() a color-mix() token resolves to. A painted pixel is
 * plain sRGB whatever the token is written in.
 */
let pixel: CanvasRenderingContext2D | null | undefined;
function resolved(name: string): string {
  const probe = element("span");
  probe.style.color = `var(--${name})`;
  document.body.append(probe);
  const value = getComputedStyle(probe).color;
  probe.remove();
  pixel ??= document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  if (pixel === null) return value;
  pixel.clearRect(0, 0, 1, 1);
  pixel.fillStyle = value;
  pixel.fillRect(0, 0, 1, 1);
  const [r, g, b] = pixel.getImageData(0, 0, 1, 1).data;
  return `rgb(${r ?? 0}, ${g ?? 0}, ${b ?? 0})`;
}

async function drawMermaid(source: string): Promise<string> {
  mermaidLoad ??= import("mermaid").then((module) => module.default);
  const mermaid = await mermaidLoad;
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: "strict",
    suppressErrorRendering: true,
    theme: "base",
    fontFamily: getComputedStyle(document.documentElement).fontFamily,
    themeVariables: {
      darkMode: dark().matches,
      background: resolved("paper"),
      primaryColor: resolved("wash"),
      primaryTextColor: resolved("ink"),
      primaryBorderColor: resolved("rule-strong"),
      secondaryColor: resolved("tint"),
      tertiaryColor: resolved("paper"),
      lineColor: resolved("ink-muted"),
      textColor: resolved("ink"),
    },
  });
  const id = `mermaid-${++diagramCount}`;
  try {
    const { svg } = await mermaid.render(id, source);
    return svg;
  } finally {
    // A failed render can leave its scratch element behind.
    document.getElementById(id)?.remove();
    document.getElementById(`d${id}`)?.remove();
  }
}

class DiagramView implements NodeView {
  dom: HTMLElement;
  contentDOM: HTMLElement;
  private drawing = element("div", "diagram-drawing");
  private figcaption = element("figcaption");
  private node: Node;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private drawn = 0;
  private redraw = () => this.schedule(0);
  constructor(node: Node, view: EditorView, getPos: () => number | undefined) {
    this.node = node;
    this.dom = element("figure", "figure diagram");
    this.drawing.contentEditable = "false";
    this.drawing.addEventListener(
      "mousedown",
      editSource(view, getPos, () => this.node),
    );
    const pre = element("pre", "diagram-source");
    pre.dataset["language"] = "mermaid";
    this.contentDOM = element("code");
    pre.append(this.contentDOM);
    this.figcaption.contentEditable = "false";
    this.dom.append(this.drawing, pre, this.figcaption);
    dark().addEventListener("change", this.redraw);
    this.sync();
    this.schedule(0);
  }
  private sync() {
    placeFigure(this.dom, this.node);
    caption(this.figcaption, this.node);
  }
  private schedule(delay: number) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.draw(), delay);
  }
  private async draw() {
    const draw = ++this.drawn;
    const source = this.node.textContent.trim();
    if (source === "") {
      this.dom.dataset["state"] = "empty";
      this.drawing.replaceChildren(
        element("p", "figure-missing", "Write Mermaid source here to draw a diagram."),
      );
      return;
    }
    try {
      const svg = await drawMermaid(source);
      if (draw !== this.drawn) return;
      this.drawing.innerHTML = svg;
      this.drawing.setAttribute("role", "img");
      this.drawing.setAttribute("aria-label", String(this.node.attrs["caption"] || "Diagram"));
      this.dom.dataset["state"] = "drawn";
    } catch (error) {
      if (draw !== this.drawn) return;
      const message = error instanceof Error ? error.message : String(error);
      this.drawing.removeAttribute("role");
      this.drawing.replaceChildren(
        element(
          "p",
          "figure-problem",
          `This diagram could not be drawn. ${message.split("\n")[0] ?? ""}`,
        ),
      );
      this.dom.dataset["state"] = "error";
    }
  }
  update(node: Node) {
    if (node.type !== this.node.type) return false;
    const changed = node.textContent !== this.node.textContent;
    this.node = node;
    this.sync();
    if (changed) this.schedule(350);
    return true;
  }
  ignoreMutation(mutation: { type: string; target: globalThis.Node }) {
    return !this.contentDOM.contains(mutation.target);
  }
  destroy() {
    clearTimeout(this.timer);
    dark().removeEventListener("change", this.redraw);
  }
}

type Katex = typeof KaTeX;
let katexLoad: Promise<Katex> | null = null;
const serializer = DOMSerializer.fromSchema(schema);

/** A code block whose language makes it an exhibit: its text stays editable under the drawing. */
class ExhibitView implements NodeView {
  dom: HTMLElement;
  contentDOM: HTMLElement;
  readonly exhibit: Exhibit;
  private drawing = element("div", "exhibit-drawing");
  private pre = element("pre");
  private node: Node;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private drawn = 0;
  constructor(node: Node, view: EditorView, getPos: () => number | undefined, exhibit: Exhibit) {
    this.node = node;
    this.exhibit = exhibit;
    this.dom = element("div", "exhibit");
    this.dom.dataset["exhibit"] = exhibit;
    this.drawing.contentEditable = "false";
    this.contentDOM = element("code");
    this.pre.append(this.contentDOM);
    if (exhibit === "prompt") {
      // A prompt's text is what readers read; the bar above it labels it and copies it.
      const bar = element("div", "prompt-bar");
      bar.contentEditable = "false";
      const said = element("span", "prompt-said");
      said.setAttribute("role", "status");
      const copy = control("Copy", icons.copy, async () => {
        const done = await copyText(this.node.textContent);
        said.textContent = done ? "Copied" : "Copying failed; select the text instead.";
        setTimeout(() => (said.textContent = ""), 2000);
      });
      bar.append(element("span", "prompt-label", "Prompt"), said, copy);
      this.dom.append(bar, this.pre);
    } else {
      this.drawing.addEventListener(
        "mousedown",
        editSource(view, getPos, () => this.node),
      );
      this.dom.append(this.drawing, this.pre);
    }
    this.sync();
    this.draw();
  }
  private sync() {
    this.dom.id = String(this.node.attrs["id"] ?? "");
    this.pre.dataset["language"] = String(this.node.attrs["language"]);
  }
  /** Draws the exhibit; a text it cannot draw shows a problem, never takes the editor down. */
  private draw() {
    try {
      this.drawExhibit();
    } catch {
      this.dom.dataset["state"] = "error";
      this.drawing.replaceChildren(element("p", "figure-problem", "This could not be drawn."));
    }
  }
  private drawExhibit() {
    const draw = ++this.drawn;
    const text = this.node.textContent;
    this.dom.dataset["state"] = text.trim() === "" ? "empty" : "drawn";
    switch (this.exhibit) {
      case "prompt":
        return;
      case "formula": {
        if (text.trim() === "") {
          this.drawing.replaceChildren(
            element("p", "figure-missing", "Write a LaTeX formula here."),
          );
          return;
        }
        katexLoad ??= import("katex").then((module) => module.default);
        void katexLoad.then(
          (katex) => {
            if (draw !== this.drawn) return;
            this.drawing.innerHTML = katex.renderToString(text, {
              displayMode: true,
              throwOnError: false,
              trust: false,
              output: "htmlAndMathml",
            });
          },
          () => {
            this.drawing.replaceChildren(
              element("p", "figure-problem", "The formula could not be drawn."),
            );
          },
        );
        return;
      }
      case "csv": {
        const table = csvTable(text);
        if (table === undefined) {
          this.drawing.replaceChildren(
            element("p", "figure-missing", "Write CSV here: a header line, then a line per row."),
          );
          return;
        }
        const records = text.split(/\r?\n/).filter((line) => line.trim() !== "").length - 1;
        const grid = serializer.serializeNode(table);
        this.drawing.replaceChildren(grid);
        // The widest row drawn: rows may be ragged, and only the first maxGridRows are drawn.
        const columns = csvWidth(text, maxGridRows + 1);
        const cut = [
          records > maxGridRows ? `${maxGridRows} rows of about ${records}` : "",
          columns > maxColumns ? `${maxColumns} columns of ${columns}` : "",
        ].filter((part) => part !== "");
        if (cut.length > 0)
          this.drawing.append(
            element("p", "figure-missing", `The first ${cut.join(" and the first ")}.`),
          );
        return;
      }
      case "markdown": {
        if (text.trim() === "") {
          this.drawing.replaceChildren(element("p", "figure-missing", "Write Markdown here."));
          return;
        }
        // bodyHtml escapes every word and keeps only safe links: nothing in it runs.
        this.drawing.innerHTML = bodyHtml(fromMarkdown(text), { fileUrl, artifactUrl });
        return;
      }
    }
  }
  update(node: Node) {
    if (node.type !== this.node.type || exhibitOf(node) !== this.exhibit) return false;
    const changed = node.textContent !== this.node.textContent;
    this.node = node;
    this.sync();
    if (changed) {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.draw(), 200);
    }
    return true;
  }
  stopEvent(event: Event) {
    return event.target instanceof Element && !!event.target.closest(".figure-control");
  }
  ignoreMutation(mutation: { type: string; target: globalThis.Node }) {
    return !this.contentDOM.contains(mutation.target);
  }
  destroy() {
    clearTimeout(this.timer);
  }
}

/** Plain code, drawn as the schema does; it turns into an exhibit when its language makes one. */
class CodeView implements NodeView {
  dom: HTMLElement;
  contentDOM: HTMLElement;
  private node: Node;
  constructor(node: Node) {
    this.node = node;
    this.dom = element("pre");
    this.contentDOM = element("code");
    this.dom.append(this.contentDOM);
    this.sync();
  }
  private sync() {
    this.dom.id = String(this.node.attrs["id"] ?? "");
    const language = this.node.attrs["language"] as string | null;
    if (language === null) delete this.dom.dataset["language"];
    else this.dom.dataset["language"] = language;
  }
  update(node: Node) {
    if (node.type !== this.node.type || exhibitOf(node) !== undefined) return false;
    this.node = node;
    this.sync();
    return true;
  }
}

// ---------------------------------------------------------------------------------------------
// Chips

const chipLang = (view: EditorView) =>
  view.dom.closest<HTMLElement>("[lang]")?.lang || navigator.language;

export function formatDate(value: string, lang: string): string {
  const date = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return value;
  try {
    return new Intl.DateTimeFormat(lang, { dateStyle: "medium", timeZone: "UTC" }).format(date);
  } catch {
    return value;
  }
}

/**
 * One small panel at a time beside a chip: the date field or the dropdown's options. It lives in
 * the top layer, outside the text, and closes on Escape or a click elsewhere.
 */
function chipPanel(
  anchor: HTMLElement,
  label: string,
  fill: (panel: HTMLElement, close: () => void) => void,
  takeFocus = true,
) {
  document.querySelector(".chip-panel")?.remove();
  const panel = element("div", "panel chip-panel");
  panel.setAttribute("popover", "auto");
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", label);
  const close = () => panel.hidePopover();
  panel.addEventListener("toggle", (event) => {
    if ((event as ToggleEvent).newState === "closed") panel.remove();
  });
  fill(panel, close);
  document.body.append(panel);
  panel.showPopover();
  const box = anchor.getBoundingClientRect();
  const width = panel.offsetWidth;
  const height = panel.offsetHeight;
  panel.style.left = `${Math.max(8, Math.min(box.left, innerWidth - width - 8))}px`;
  panel.style.top = `${box.bottom + height + 8 <= innerHeight ? box.bottom + 6 : Math.max(8, box.top - height - 6)}px`;
  if (takeFocus) panel.querySelector<HTMLElement>("input, [aria-pressed='true'], button")?.focus();
}

/**
 * While editing, a click or tap on a link or a tab chip places the caret, and this panel beside it
 * names where it goes with Open, so a touch screen can follow it. The caret keeps the focus, so
 * typing goes on; Escape or a click elsewhere closes it.
 */
export function linkPanel(anchor: HTMLElement, where: string, open: () => void) {
  chipPanel(
    anchor,
    "Link",
    (panel, close) => {
      panel.classList.add("link-panel");
      const button = element("button", "bar-button", "Open");
      button.type = "button";
      button.insertAdjacentHTML("afterbegin", icons.out);
      button.addEventListener("click", () => {
        close();
        open();
      });
      panel.append(element("span", "link-where", where), button);
    },
    false,
  );
}

abstract class ChipView implements NodeView {
  dom: HTMLElement;
  protected node: Node;
  protected view: EditorView;
  protected getPos: () => number | undefined;
  constructor(
    node: Node,
    view: EditorView,
    getPos: () => number | undefined,
    tag: string,
    kind: string,
  ) {
    this.node = node;
    this.view = view;
    this.getPos = getPos;
    this.dom = document.createElement(tag);
    this.dom.className = `chip ${kind}`;
    this.dom.dataset["chip"] = node.type.name;
    this.dom.contentEditable = "false";
    this.dom.addEventListener("click", (event) => this.click(event));
  }
  protected abstract sync(): void;
  protected click(_event: MouseEvent): void {}
  /** Sets this chip's attributes in one step, so undo and collaboration see one change. */
  protected set(attrs: Record<string, unknown>) {
    const pos = this.getPos();
    if (pos === undefined || !this.view.editable) return;
    const next = this.node.type.create({ ...this.node.attrs, ...attrs });
    try {
      next.check();
    } catch {
      return;
    }
    this.view.dispatch(this.view.state.tr.setNodeMarkup(pos, undefined, next.attrs));
    this.view.focus();
  }
  update(node: Node) {
    if (node.type !== this.node.type) return false;
    this.node = node;
    this.sync();
    return true;
  }
  ignoreMutation() {
    return true;
  }
}

class MentionView extends ChipView {
  constructor(node: Node, view: EditorView, getPos: () => number | undefined) {
    super(node, view, getPos, "span", "mention");
    this.sync();
  }
  protected sync() {
    this.dom.textContent = `@${String(this.node.attrs["name"])}`;
  }
}

class DateView extends ChipView {
  constructor(node: Node, view: EditorView, getPos: () => number | undefined) {
    super(node, view, getPos, "time", "date");
    this.sync();
  }
  protected sync() {
    const value = String(this.node.attrs["value"]);
    this.dom.setAttribute("datetime", value);
    this.dom.textContent = formatDate(value, chipLang(this.view));
    this.dom.title = value;
  }
  protected override click() {
    if (!this.view.editable) return;
    chipPanel(this.dom, "Date", (panel, close) => {
      const field = element("input");
      field.type = "date";
      field.value = String(this.node.attrs["value"]);
      field.setAttribute("aria-label", "Date");
      field.addEventListener("change", () => {
        if (field.value) this.set({ value: field.value });
      });
      field.addEventListener("keydown", (event) => {
        if (event.key === "Enter") {
          close();
          this.view.focus();
        }
      });
      panel.append(field);
    });
  }
  stopEvent(event: Event) {
    return this.view.editable && (event.type === "mousedown" || event.type === "click");
  }
}

class DropdownView extends ChipView {
  private value = element("span");
  constructor(node: Node, view: EditorView, getPos: () => number | undefined) {
    super(node, view, getPos, "span", "dropdown");
    const chevron = element("span", "chip-chevron");
    chevron.innerHTML = icons.chevron;
    this.dom.append(this.value, chevron);
    this.sync();
  }
  protected sync() {
    const value = this.node.attrs["value"] as string | null;
    this.value.textContent = value ?? "Choose";
    this.dom.dataset["empty"] = String(value === null);
  }
  /** The dropdowns down this chip's table column, itself among them; only itself outside a table. */
  private column(pos: number) {
    const found = columnDropdowns(this.view.state.doc, pos);
    return found.some((each) => each.pos === pos) ? found : [{ pos, node: this.node }];
  }
  /** Sets this chip's value, the column's shared list taking `added`; a refusal says why. */
  private choose(value: string, added?: string): string | null {
    const pos = this.getPos();
    if (pos === undefined || !this.view.editable) return null;
    const tr = chooseOption(this.view.state, pos, value, added);
    if (typeof tr === "string") return tr;
    if (tr.docChanged) this.view.dispatch(tr);
    this.view.focus();
    return null;
  }
  protected override click() {
    if (!this.view.editable) return;
    const pos = this.getPos();
    if (pos === undefined) return;
    const column = this.column(pos);
    chipPanel(this.dom, "Choose a value", (panel, close) => {
      const problem = element("p", "chip-problem");
      problem.setAttribute("role", "alert");
      problem.hidden = true;
      /** Closes the panel on a value set, or says why it wasn't. */
      const settle = (refused: string | null) => {
        if (refused === null) close();
        else {
          problem.textContent = refused;
          problem.hidden = false;
        }
      };
      const items = element("div", "panel-items");
      const options = sharedOptions(column);
      const current = this.node.attrs["value"] as string | null;
      for (const option of options) {
        const button = element("button", "", option);
        button.type = "button";
        button.setAttribute("aria-pressed", String(option === current));
        button.addEventListener("click", () => settle(this.choose(option)));
        items.append(button);
      }
      const form = element("form", "chip-add");
      const field = element("input");
      field.placeholder = column.length > 1 ? "Add an option to this column" : "Add an option";
      field.maxLength = maxChipText;
      field.setAttribute("aria-label", field.placeholder);
      form.append(field, problem);
      form.addEventListener("submit", (event) => {
        event.preventDefault();
        const word = field.value.trim();
        if (word !== "") settle(this.choose(word, word));
      });
      panel.append(items, element("hr"), form);
    });
  }
  stopEvent(event: Event) {
    return this.view.editable && (event.type === "mousedown" || event.type === "click");
  }
}

class TabLinkView extends ChipView {
  constructor(node: Node, view: EditorView, getPos: () => number | undefined) {
    super(node, view, getPos, "span", "tab-link");
    tabChips.add(this);
    this.sync();
  }
  refresh() {
    this.sync();
  }
  destroy() {
    tabChips.delete(this);
  }
  protected sync() {
    const id = String(this.node.attrs["tab"]);
    const live = page?.tabs().find((tab) => tab.id === id);
    this.dom.innerHTML = icons.page;
    this.dom.append(element("span", "", live?.title || String(this.node.attrs["title"]) || "Tab"));
    this.dom.dataset["gone"] = String(page !== null && live === undefined);
    this.dom.title = page === null ? "" : live ? "Open this tab" : "This tab was deleted";
  }
  protected override click(event: MouseEvent) {
    // As with links: while editing, Ctrl or Cmd follows it, and a plain click or tap selects it and
    // offers Open beside it.
    const id = String(this.node.attrs["tab"]);
    const live = page?.tabs().find((tab) => tab.id === id);
    if (!live) return;
    if (this.view.editable && !(event.metaKey || event.ctrlKey))
      linkPanel(this.dom, live.title || "Untitled", () => page?.openTab(id));
    else page?.openTab(id);
  }
}

class ArtifactLinkView extends ChipView {
  constructor(node: Node, view: EditorView, getPos: () => number | undefined) {
    const href = artifactUrl(String(node.attrs["ref"]));
    super(node, view, getPos, href === undefined ? "span" : "a", "artifact-link");
    this.sync();
  }
  // A link and a refused reference are different elements, so a change between them redraws the
  // chip rather than leave the old href on a reference that no longer opens anything.
  override update(node: Node) {
    const opens = artifactUrl(String(node.attrs["ref"])) !== undefined;
    if (opens !== this.dom instanceof HTMLAnchorElement) return false;
    return super.update(node);
  }
  protected sync() {
    const href = artifactUrl(String(this.node.attrs["ref"]));
    this.dom.innerHTML = icons.artifact;
    this.dom.append(element("span", "", String(this.node.attrs["title"]) || "Artifact"));
    if (this.dom instanceof HTMLAnchorElement && href !== undefined) {
      this.dom.href = href;
      this.dom.target = "_blank";
      this.dom.rel = "noopener noreferrer";
    }
  }
  // The anchor's own click is taken over, so editing never opens it by accident: there a plain
  // click or tap selects it and offers Open beside it, and Ctrl or Cmd opens it at once.
  protected override click(event: MouseEvent) {
    if (!(this.dom instanceof HTMLAnchorElement)) return;
    event.preventDefault();
    const href = this.dom.href;
    const open = () => window.open(href, "_blank", "noopener,noreferrer");
    if (this.view.editable && !(event.metaKey || event.ctrlKey)) linkPanel(this.dom, href, open);
    else open();
  }
}

// ---------------------------------------------------------------------------------------------

type Pos = () => number | undefined;

export const richViews = {
  image: (node: Node) => new ImageView(node),
  attachment: (node: Node) => new AttachmentView(node),
  chart: (node: Node) => new ChartView(node),
  diagram: (node: Node, view: EditorView, getPos: Pos) => new DiagramView(node, view, getPos),
  code_block: (node: Node, view: EditorView, getPos: Pos): NodeView => {
    const exhibit = exhibitOf(node);
    return exhibit === undefined
      ? new CodeView(node)
      : new ExhibitView(node, view, getPos, exhibit);
  },
  mention: (node: Node, view: EditorView, getPos: Pos) => new MentionView(node, view, getPos),
  date: (node: Node, view: EditorView, getPos: Pos) => new DateView(node, view, getPos),
  dropdown: (node: Node, view: EditorView, getPos: Pos) => new DropdownView(node, view, getPos),
  tab_link: (node: Node, view: EditorView, getPos: Pos) => new TabLinkView(node, view, getPos),
  artifact_link: (node: Node, view: EditorView, getPos: Pos) =>
    new ArtifactLinkView(node, view, getPos),
};

/** The figure a node selection or the caret is on: an image, a chart or a diagram. */
export function selectedFigure(view: EditorView): { node: Node; pos: number } | null {
  const { selection } = view.state;
  if (selection instanceof NodeSelection) {
    const name = selection.node.type.name;
    return name === "image" || name === "chart" || name === "diagram"
      ? { node: selection.node, pos: selection.from }
      : null;
  }
  const { $head } = selection;
  for (let depth = $head.depth; depth > 0; depth--)
    if ($head.node(depth).type.name === "diagram")
      return { node: $head.node(depth), pos: $head.before(depth) };
  return null;
}
