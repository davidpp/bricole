// The document's ProseMirror schema: every block and mark a page holds, shared by the editor, which
// draws it, and the server, which validates every write against it. Every block carries a stable
// `id`. Table rows and cells have none; a cell is found by its position in the table. Attribute
// values are checked here, so a stored node is valid only if this schema accepts it.
import { isReference } from "@bricole/sdk/server";
import { type Attrs, type DOMOutputSpec, type Mark, type Node, Schema } from "prosemirror-model";
import { TableMap, tableNodes } from "prosemirror-tables";

/** A new block id: `b` and ten base-36 characters, random. */
export function newId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  return "b" + Array.from(bytes, (byte) => (byte % 36).toString(36)).join("");
}

export const idPattern = /^[A-Za-z0-9_-]{1,40}$/;

const oneOf =
  (values: readonly string[], what: string) =>
  (value: unknown): void => {
    if (typeof value !== "string" || !values.includes(value))
      throw new RangeError(`${what} is one of ${values.join(", ")}.`);
  };
const nullOr = (check: (value: unknown) => void) => (value: unknown) => {
  if (value !== null) check(value);
};
const blockId = (value: unknown) => {
  if (value !== null && (typeof value !== "string" || !idPattern.test(value)))
    throw new RangeError("A block id is 1 to 40 letters, digits, _ or -.");
};

export const alignments = ["left", "center", "right", "justify"] as const;
export const calloutTones = ["note", "tip", "important", "warning", "caution"] as const;
export const highlightColors = ["yellow", "green", "blue", "purple", "pink", "gray"] as const;
export const textColors = ["red", "orange", "green", "blue", "purple"] as const;
export const cellColors = ["gray", "red", "orange", "yellow", "green", "blue", "purple"] as const;
export const tableWidths = ["normal", "flexible", "full"] as const;
/** The longest intent a pending block holds. */
export const maxIntent = 500;
export type CalloutTone = (typeof calloutTones)[number];

/** Links reach the web, mail, or a block of this document (`#<block id>`), and nothing else. */
export function safeHref(href: unknown): href is string {
  if (typeof href !== "string" || href.length > 2048) return false;
  if (href.startsWith("#")) return idPattern.test(href.slice(1));
  return /^(https?:|mailto:)/i.test(href);
}

const id = { default: null, validate: blockId };
const align = { default: null, validate: nullOr(oneOf(alignments, "align")) };
const alignStyle = (node: Node) =>
  node.attrs["align"] ? { style: `text-align: ${String(node.attrs["align"])}` } : {};
const domId = (node: Node) => (node.attrs["id"] ? { id: String(node.attrs["id"]) } : {});
// Typed structurally: the server checks this schema with no DOM types.
const readAlign = (dom: { style: { textAlign: string } }) => {
  const value = dom.style.textAlign;
  return (alignments as readonly string[]).includes(value) ? value : null;
};

export const figureAligns = ["left", "center", "right"] as const;
export const maxAlt = 500;
export const maxCaption = 300;
export const maxFileName = 200;
export const maxChipText = 120;
export const maxOptions = 20;

const shortText =
  (max: number, what: string, min = 0) =>
  (value: unknown): void => {
    if (typeof value !== "string" || value.length < min || value.length > max)
      throw new RangeError(`${what} is ${min} to ${max} characters.`);
  };
const wholeCheck = (value: unknown, low: number, high: number, what: string) => {
  if (typeof value !== "number" || !Number.isInteger(value) || value < low || value > high)
    throw new RangeError(`${what} is a whole number from ${low} to ${high}.`);
};
const percent = (value: unknown) => wholeCheck(value, 10, 100, "A figure's width in percent");
/** A suggestion's id: `s` and ten base-36 characters. */
export const suggestionPattern = /^s[a-z0-9]{10}$/;
const suggestionId = (value: unknown) => {
  if (typeof value !== "string" || !suggestionPattern.test(value))
    throw new RangeError("A suggestion id is s and ten letters or digits.");
};
/** A file of this document, by id: the bytes are in its database (src/files.ts). */
const fileRef = (value: unknown) => {
  if (typeof value !== "string" || !idPattern.test(value))
    throw new RangeError("A file is named by its id, as an upload answered it.");
};
const cropCheck = (value: unknown) => {
  const crop = value as Record<string, unknown> | null;
  const parts = ["x", "y", "w", "h"].map((key) => crop?.[key]);
  if (
    typeof crop !== "object" ||
    crop === null ||
    Object.keys(crop).length !== 4 ||
    !parts.every((part) => typeof part === "number" && part >= 0 && part <= 1)
  )
    throw new RangeError("A crop is {x, y, w, h}, each a fraction of the picture from 0 to 1.");
  const [x, y, w, h] = parts as number[];
  if (w! <= 0 || h! <= 0 || x! + w! > 1 + 1e-9 || y! + h! > 1 + 1e-9)
    throw new RangeError("A crop keeps part of the picture: w and h above 0, inside its edges.");
};
export const actorPattern = /^act_[a-z0-9]{1,40}$/;
const actorCheck = (value: unknown) => {
  if (typeof value !== "string" || !actorPattern.test(value))
    throw new RangeError("A mention names a person by their act_ ID.");
};
/** A calendar date as YYYY-MM-DD. */
export function isDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
const dateCheck = (value: unknown) => {
  if (!isDate(value)) throw new RangeError("A date is a calendar day as YYYY-MM-DD.");
};
const optionsCheck = (value: unknown) => {
  if (
    !Array.isArray(value) ||
    value.length < 1 ||
    value.length > maxOptions ||
    new Set(value).size !== value.length ||
    !value.every(
      (item) => typeof item === "string" && item.trim() !== "" && item.length <= maxChipText,
    )
  )
    throw new RangeError(
      `A dropdown's options are 1 to ${maxOptions} different words, each at most ${maxChipText} characters.`,
    );
};
const tabRef = (value: unknown) => {
  if (typeof value !== "string" || !idPattern.test(value))
    throw new RangeError("A tab chip names a tab by its id.");
};
export const artifactRefRule = "A link to another artifact is bricole://<its art_ ID>.";
// A chip written before references followed the SDK's rule may hold a looser id. Such a
// document still loads and its chip shows, but never opens; a write adds no new one (checkDoc).
const olderRef = /^bricole:\/\/art_[a-z0-9]{1,40}$/;
/** A chip's reference as a document may hold it: one the SDK accepts, or one an older release accepted. */
export const isStoredRef = (value: unknown): value is string =>
  typeof value === "string" && (isReference(value) || olderRef.test(value));
const artifactRefCheck = (value: unknown) => {
  if (!isStoredRef(value)) throw new RangeError(artifactRefRule);
};
const chartCheck = (value: unknown) => {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new RangeError("A chart's definition is an object (references/charts.md).");
};
/** Every attribute as one JSON data attribute, so a copy and paste in the editor keeps them. */
const dataAttrs = (node: Node) => ({ "data-attrs": JSON.stringify(node.attrs) });
const fromData = (dom: { getAttribute(name: string): string | null }): Attrs | false => {
  try {
    const value: unknown = JSON.parse(dom.getAttribute("data-attrs") ?? "");
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Attrs)
      : false;
  } catch {
    return false;
  }
};

const cells = tableNodes({
  tableGroup: "block",
  cellContent: "paragraph+",
  cellAttributes: {
    background: {
      default: null,
      getFromDOM: (dom) => {
        const value = dom.getAttribute("data-color");
        return value !== null && (cellColors as readonly string[]).includes(value) ? value : null;
      },
      setDOMAttr: (value, attrs) => {
        if (typeof value === "string") attrs["data-color"] = value;
      },
    },
    align: {
      default: null,
      getFromDOM: readAlign,
      setDOMAttr: (value, attrs) => {
        if (typeof value === "string") attrs["style"] = `text-align: ${value}`;
      },
    },
  },
});
const cellAttrsCheck = (attrs: Attrs) => {
  nullOr(oneOf(cellColors, "A cell colour"))(attrs["background"]);
  nullOr(oneOf(alignments, "A cell alignment"))(attrs["align"]);
};

const heading = (level: number) => ({
  tag: `h${level}`,
  getAttrs: (dom: { style: { textAlign: string } }) => ({ level, align: readAlign(dom) }),
});

export const schema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: {
      group: "block",
      content: "inline*",
      attrs: { id, align },
      parseDOM: [{ tag: "p", getAttrs: (dom) => ({ align: readAlign(dom) }) }],
      toDOM: (node): DOMOutputSpec => ["p", { ...domId(node), ...alignStyle(node) }, 0],
    },
    heading: {
      group: "block",
      content: "inline*",
      defining: true,
      attrs: {
        id,
        align,
        level: {
          default: 2,
          validate: (value: unknown) => {
            if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 6)
              throw new RangeError("A heading level is 1 to 6.");
          },
        },
      },
      parseDOM: [1, 2, 3, 4, 5, 6].map(heading),
      toDOM: (node): DOMOutputSpec => [
        "h" + String(node.attrs["level"]),
        { ...domId(node), ...alignStyle(node) },
        0,
      ],
    },
    blockquote: {
      group: "block",
      content: "block+",
      defining: true,
      attrs: { id },
      parseDOM: [{ tag: "blockquote" }],
      toDOM: (node): DOMOutputSpec => ["blockquote", domId(node), 0],
    },
    callout: {
      group: "block",
      content: "block+",
      defining: true,
      attrs: { id, tone: { default: "note", validate: oneOf(calloutTones, "A callout tone") } },
      parseDOM: [
        {
          tag: "aside[data-tone]",
          getAttrs: (dom) => {
            const tone = dom.getAttribute("data-tone");
            return {
              tone: (calloutTones as readonly (string | null)[]).includes(tone) ? tone : "note",
            };
          },
        },
      ],
      toDOM: (node): DOMOutputSpec => [
        "aside",
        { ...domId(node), class: "callout", "data-tone": String(node.attrs["tone"]) },
        0,
      ],
    },
    toggle: {
      // The first paragraph is the summary; the rest is the body each reader opens for themselves.
      group: "block",
      content: "paragraph block*",
      defining: true,
      attrs: { id },
      parseDOM: [{ tag: "div.toggle" }, { tag: "details" }],
      toDOM: (node): DOMOutputSpec => ["div", { ...domId(node), class: "toggle" }, 0],
    },
    pending: {
      // A placeholder an agent fills later: what will stand here, in a sentence. A fill replaces
      // it, and the page draws it as that sentence, waiting.
      group: "block",
      atom: true,
      selectable: true,
      attrs: {
        id,
        intent: {
          default: "",
          validate: (value: unknown) => {
            if (typeof value !== "string" || value.length > maxIntent)
              throw new RangeError(`A pending block's intent is at most ${maxIntent} characters.`);
          },
        },
      },
      parseDOM: [
        {
          tag: "div.pending",
          getAttrs: (dom) => ({
            intent: (dom.getAttribute("data-intent") ?? "").slice(0, maxIntent),
          }),
        },
      ],
      toDOM: (node): DOMOutputSpec => [
        "div",
        { ...domId(node), class: "pending", "data-intent": String(node.attrs["intent"]) },
        String(node.attrs["intent"]),
      ],
    },
    instructions: {
      // Standing instructions for agents that write in this document; SKILL.md has them read it
      // before their first edit. People see and edit it like a callout.
      group: "block",
      content: "block+",
      defining: true,
      attrs: { id },
      parseDOM: [{ tag: "aside.instructions" }],
      toDOM: (node): DOMOutputSpec => ["aside", { ...domId(node), class: "instructions" }, 0],
    },
    toc: {
      // A table of contents drawn from the tab's headings 1 to 3 every time it is shown.
      group: "block",
      atom: true,
      selectable: true,
      attrs: { id },
      parseDOM: [{ tag: "nav.toc" }],
      toDOM: (node): DOMOutputSpec => ["nav", { ...domId(node), class: "toc" }],
    },
    horizontal_rule: {
      group: "block",
      attrs: { id },
      parseDOM: [{ tag: "hr" }],
      toDOM: (node): DOMOutputSpec => ["hr", domId(node)],
    },
    code_block: {
      group: "block",
      content: "text*",
      marks: "",
      code: true,
      defining: true,
      attrs: {
        id,
        language: {
          default: null,
          validate: nullOr((value) => {
            if (typeof value !== "string" || !/^[\w#+.-]{1,32}$/.test(value))
              throw new RangeError("A code language is a short name such as ts or python.");
          }),
        },
      },
      parseDOM: [
        {
          tag: "pre",
          preserveWhitespace: "full",
          getAttrs: (dom) => {
            const language = /language-([\w#+.-]{1,32})/.exec(
              dom.querySelector("code")?.className ?? "",
            )?.[1];
            return { language: language ?? null };
          },
        },
      ],
      toDOM: (node): DOMOutputSpec => [
        "pre",
        {
          ...domId(node),
          ...(node.attrs["language"] ? { "data-language": String(node.attrs["language"]) } : {}),
        },
        ["code", 0],
      ],
    },
    bullet_list: {
      group: "block",
      content: "list_item+",
      attrs: { id },
      parseDOM: [{ tag: "ul" }],
      toDOM: (node): DOMOutputSpec => ["ul", domId(node), 0],
    },
    ordered_list: {
      group: "block",
      content: "list_item+",
      attrs: {
        id,
        start: {
          default: 1,
          validate: (value: unknown) => {
            if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 1e9)
              throw new RangeError("A list starts at a whole number.");
          },
        },
      },
      parseDOM: [
        {
          tag: "ol",
          getAttrs: (dom) => {
            const start = Number(dom.getAttribute("start") ?? 1);
            return { start: Number.isInteger(start) && start >= 0 ? start : 1 };
          },
        },
      ],
      toDOM: (node): DOMOutputSpec => [
        "ol",
        { ...domId(node), ...(node.attrs["start"] === 1 ? {} : { start: node.attrs["start"] }) },
        0,
      ],
    },
    list_item: {
      // `checked` is null for a plain item, and true or false for an item of a check list.
      content: "paragraph block*",
      defining: true,
      attrs: {
        id,
        checked: {
          default: null,
          validate: (value: unknown) => {
            if (value !== null && typeof value !== "boolean")
              throw new RangeError("checked is true, false or null.");
          },
        },
      },
      parseDOM: [
        {
          tag: "li",
          getAttrs: (dom) => {
            const marked = dom.getAttribute("data-checked");
            if (marked !== null) return { checked: marked === "true" };
            const box = dom.querySelector(":scope > input[type=checkbox]");
            return { checked: box === null ? null : box.hasAttribute("checked") };
          },
        },
      ],
      toDOM: (node): DOMOutputSpec => [
        "li",
        {
          ...domId(node),
          ...(node.attrs["checked"] === null
            ? {}
            : { "data-checked": String(node.attrs["checked"]), class: "check" }),
        },
        0,
      ],
    },
    ...cells,
    table: {
      ...cells.table,
      attrs: { id, width: { default: "normal", validate: oneOf(tableWidths, "A table width") } },
      parseDOM: [{ tag: "table" }],
      toDOM: (node): DOMOutputSpec => [
        "div",
        { class: "table-frame", "data-width": String(node.attrs["width"]) },
        ["table", domId(node), ["tbody", 0]],
      ],
    },
    image: {
      // A picture whose bytes are a file in the document's database (src/files.ts), named by id.
      group: "block",
      atom: true,
      selectable: true,
      draggable: true,
      attrs: {
        id,
        file: { default: null, validate: fileRef },
        alt: { default: "", validate: shortText(maxAlt, "An image's alt text") },
        caption: { default: "", validate: shortText(maxCaption, "A caption") },
        width: { default: null, validate: nullOr(percent) },
        align: { default: null, validate: nullOr(oneOf(figureAligns, "A figure's alignment")) },
        crop: { default: null, validate: nullOr(cropCheck) },
      },
      parseDOM: [{ tag: "figure.image[data-attrs]", getAttrs: fromData }],
      toDOM: (node): DOMOutputSpec => [
        "figure",
        { ...domId(node), class: "image", ...dataAttrs(node) },
      ],
    },
    attachment: {
      // A file readers download, its bytes in the document's database like an image's.
      group: "block",
      atom: true,
      selectable: true,
      draggable: true,
      attrs: {
        id,
        file: { default: null, validate: fileRef },
        name: { default: "file", validate: shortText(maxFileName, "A file name", 1) },
        size: { default: 0, validate: (value: unknown) => wholeCheck(value, 0, 1e10, "size") },
      },
      parseDOM: [{ tag: "div.attachment[data-attrs]", getAttrs: fromData }],
      toDOM: (node): DOMOutputSpec => [
        "div",
        { ...domId(node), class: "attachment", ...dataAttrs(node) },
        String(node.attrs["name"]),
      ],
    },
    chart: {
      // A chart drawn by app code from a closed definition and its rows (src/doc/chart.ts): the
      // rows ride in `sources`, inline or as a CSV file. No code an author wrote runs.
      group: "block",
      atom: true,
      selectable: true,
      draggable: true,
      attrs: {
        id,
        definition: { default: null, validate: chartCheck },
        sources: { default: null, validate: () => undefined },
        caption: { default: "", validate: shortText(maxCaption, "A caption") },
        width: { default: null, validate: nullOr(percent) },
        align: { default: null, validate: nullOr(oneOf(figureAligns, "A figure's alignment")) },
      },
      parseDOM: [{ tag: "figure.chart[data-attrs]", getAttrs: fromData }],
      toDOM: (node): DOMOutputSpec => [
        "figure",
        { ...domId(node), class: "chart", ...dataAttrs(node) },
      ],
    },
    diagram: {
      // A Mermaid diagram: its source is the block's text, drawn by the page.
      group: "block",
      content: "text*",
      marks: "",
      code: true,
      defining: true,
      attrs: {
        id,
        caption: { default: "", validate: shortText(maxCaption, "A caption") },
        width: { default: null, validate: nullOr(percent) },
        align: { default: null, validate: nullOr(oneOf(figureAligns, "A figure's alignment")) },
      },
      parseDOM: [
        {
          tag: "pre.diagram",
          preserveWhitespace: "full",
          getAttrs: (dom) => fromData(dom) || {},
        },
      ],
      toDOM: (node): DOMOutputSpec => [
        "pre",
        { ...domId(node), class: "diagram", ...dataAttrs(node) },
        ["code", 0],
      ],
    },
    text: { group: "inline" },
    hard_break: {
      group: "inline",
      inline: true,
      selectable: false,
      parseDOM: [{ tag: "br" }],
      toDOM: (): DOMOutputSpec => ["br"],
    },
    mention: {
      // A person, by their act_ ID and the name shown when it was written. Notifies no one.
      group: "inline",
      inline: true,
      atom: true,
      attrs: {
        person: { default: null, validate: nullOr(actorCheck) },
        name: { default: "", validate: shortText(maxChipText, "A person's name", 1) },
      },
      parseDOM: [{ tag: "[data-chip=mention][data-attrs]", getAttrs: fromData }],
      toDOM: (node): DOMOutputSpec => [
        "span",
        { class: "chip mention", "data-chip": "mention", ...dataAttrs(node) },
        "@" + String(node.attrs["name"]),
      ],
    },
    date: {
      group: "inline",
      inline: true,
      atom: true,
      attrs: { value: { default: "2026-01-01", validate: dateCheck } },
      parseDOM: [{ tag: "[data-chip=date][data-attrs]", getAttrs: fromData }],
      toDOM: (node): DOMOutputSpec => [
        "time",
        {
          class: "chip date",
          "data-chip": "date",
          datetime: String(node.attrs["value"]),
          ...dataAttrs(node),
        },
        String(node.attrs["value"]),
      ],
    },
    dropdown: {
      // One value picked from its option list; chips down a table column share their list.
      group: "inline",
      inline: true,
      atom: true,
      attrs: {
        value: { default: null, validate: nullOr(shortText(maxChipText, "A dropdown's value", 1)) },
        options: { default: [], validate: optionsCheck },
      },
      parseDOM: [{ tag: "[data-chip=dropdown][data-attrs]", getAttrs: fromData }],
      toDOM: (node): DOMOutputSpec => [
        "span",
        { class: "chip dropdown", "data-chip": "dropdown", ...dataAttrs(node) },
        String(node.attrs["value"] ?? ""),
      ],
    },
    tab_link: {
      // Another tab of this document; `title` is its title when the chip was written.
      group: "inline",
      inline: true,
      atom: true,
      attrs: {
        tab: { default: null, validate: tabRef },
        title: { default: "", validate: shortText(maxChipText, "A tab chip's title") },
      },
      parseDOM: [{ tag: "[data-chip=tab_link][data-attrs]", getAttrs: fromData }],
      toDOM: (node): DOMOutputSpec => [
        "span",
        { class: "chip tab-link", "data-chip": "tab_link", ...dataAttrs(node) },
        String(node.attrs["title"]),
      ],
    },
    artifact_link: {
      // Another artifact, as a Bricole reference `bricole://<art_ id>`, and its title then.
      // isStoredRef also loads an older document's looser id, as a chip that does not open.
      group: "inline",
      inline: true,
      atom: true,
      attrs: {
        ref: { default: null, validate: artifactRefCheck },
        title: { default: "", validate: shortText(maxChipText, "A link's title") },
      },
      parseDOM: [{ tag: "[data-chip=artifact_link][data-attrs]", getAttrs: fromData }],
      toDOM: (node): DOMOutputSpec => [
        "span",
        { class: "chip artifact-link", "data-chip": "artifact_link", ...dataAttrs(node) },
        String(node.attrs["title"]),
      ],
    },
  },
  marks: {
    // A suggestion's words (src/doc/suggest.ts): inserted ones it would add, deleted ones it would
    // take out. The mark names the suggestion only; who made it is the server's record. A deletion
    // is cut in parts, one per run of words it struck, so words typed inside a run show as a split.
    // Neither is read back from the clipboard: pasted words never carry someone's suggestion.
    suggest_insert: {
      attrs: { id: { validate: suggestionId } },
      inclusive: false,
      toDOM: (mark: Mark): DOMOutputSpec => [
        "ins",
        {
          class: "suggestion",
          "data-suggestion": String(mark.attrs["id"]),
          "data-bricole-anchor": String(mark.attrs["id"]),
          "data-bricole-label": "Suggestion",
        },
        0,
      ],
    },
    suggest_delete: {
      attrs: {
        id: { validate: suggestionId },
        part: { default: 0, validate: (value: unknown) => wholeCheck(value, 0, 999, "A part") },
      },
      inclusive: false,
      toDOM: (mark: Mark): DOMOutputSpec => [
        "del",
        {
          class: "suggestion",
          "data-suggestion": String(mark.attrs["id"]),
          "data-bricole-anchor": String(mark.attrs["id"]),
          "data-bricole-label": "Suggestion",
        },
        0,
      ],
    },
    link: {
      attrs: {
        href: {
          validate: (value: unknown) => {
            if (!safeHref(value))
              throw new RangeError("A link is http, https, mailto or #<block id>.");
          },
        },
      },
      inclusive: false,
      parseDOM: [
        {
          tag: "a[href]",
          getAttrs: (dom) => {
            const href = dom.getAttribute("href");
            return safeHref(href) ? { href } : false;
          },
        },
      ],
      toDOM: (mark: Mark): DOMOutputSpec => [
        "a",
        { href: String(mark.attrs["href"]), rel: "noopener noreferrer" },
        0,
      ],
    },
    strong: {
      parseDOM: [
        { tag: "strong" },
        {
          tag: "b",
          getAttrs: (dom) => (dom.style.fontWeight === "normal" ? false : null),
        },
        {
          style: "font-weight",
          getAttrs: (value) => (/^(bold(er)?|[5-9]\d{2,})$/.test(value) ? null : false),
        },
      ],
      toDOM: (): DOMOutputSpec => ["strong", 0],
    },
    em: {
      parseDOM: [{ tag: "i" }, { tag: "em" }, { style: "font-style=italic" }],
      toDOM: (): DOMOutputSpec => ["em", 0],
    },
    underline: {
      parseDOM: [{ tag: "u" }, { style: "text-decoration=underline" }],
      toDOM: (): DOMOutputSpec => ["u", 0],
    },
    strike: {
      parseDOM: [{ tag: "s" }, { tag: "del" }, { style: "text-decoration=line-through" }],
      toDOM: (): DOMOutputSpec => ["s", 0],
    },
    code: {
      excludes: "_",
      parseDOM: [{ tag: "code" }],
      toDOM: (): DOMOutputSpec => ["code", 0],
    },
    highlight: {
      attrs: { color: { default: "yellow", validate: oneOf(highlightColors, "A highlight") } },
      parseDOM: [
        {
          tag: "mark",
          getAttrs: (dom) => {
            const color = dom.getAttribute("data-color");
            return {
              color: (highlightColors as readonly (string | null)[]).includes(color)
                ? color
                : "yellow",
            };
          },
        },
      ],
      toDOM: (mark: Mark): DOMOutputSpec => [
        "mark",
        { "data-color": String(mark.attrs["color"]) },
        0,
      ],
    },
    color: {
      attrs: { color: { validate: oneOf(textColors, "A text colour") } },
      parseDOM: [
        {
          tag: "span[data-color]",
          getAttrs: (dom) => {
            const color = dom.getAttribute("data-color");
            return (textColors as readonly (string | null)[]).includes(color) ? { color } : false;
          },
        },
      ],
      toDOM: (mark: Mark): DOMOutputSpec => [
        "span",
        { class: "ink", "data-color": String(mark.attrs["color"]) },
        0,
      ],
    },
  },
});

/** The node types that carry an `id`: every block but a table's rows and cells. */
export const identified = new Set(
  Object.values(schema.nodes)
    .filter((type) => type.spec.attrs?.["id"] !== undefined)
    .map((type) => type.name),
);

/** The most columns or rows one cell spans, and the widest a column is drawn, in pixels. */
export const maxSpan = 1000;
export const maxColumnWidth = 10_000;

const wholeIn = (value: unknown, low: number, high: number) =>
  typeof value === "number" && Number.isInteger(value) && value >= low && value <= high;

/**
 * Checks what prosemirror-tables declares without validation. A read checks each cell's own
 * attributes, as every release has, so a document accepted once still opens. A write (`accepted`
 * given) also checks each table's spans, column widths and geometry, a rectangle of cells that
 * neither overlap nor leave holes and whose columns each have one width: the problems the
 * editor's fixTables would otherwise rewrite on the next edit. A table equal to one in `accepted`,
 * the tab as it stood, is not new to the write and is read as stored, so a tab holding an older,
 * irregular table stays writable everywhere else.
 */
export function checkCells(node: Node, accepted?: readonly Node[]): void {
  const known = new Map<string, Node[]>();
  for (const doc of accepted ?? [])
    doc.descendants((child) => {
      if (child.type === schema.nodes["table"]) {
        const key = String(child.attrs["id"]);
        known.set(key, [...(known.get(key) ?? []), child]);
      }
      return child.isBlock;
    });
  node.descendants((child) => {
    if (child.type === schema.nodes["table"]) {
      const stored = known.get(String(child.attrs["id"]))?.some((each) => each.eq(child));
      if (accepted === undefined || stored)
        child.forEach((row) => row.forEach((cell) => cellAttrsCheck(cell.attrs)));
      else checkTable(child);
    }
    return child.isBlock;
  });
}

function checkTable(table: Node): void {
  table.forEach((row) =>
    row.forEach((cell) => {
      cellAttrsCheck(cell.attrs);
      const { colspan, rowspan, colwidth } = cell.attrs;
      if (!wholeIn(colspan, 1, maxSpan) || !wholeIn(rowspan, 1, maxSpan))
        throw new RangeError(`A cell spans 1 to ${maxSpan} columns and rows.`);
      if (
        colwidth !== null &&
        (!Array.isArray(colwidth) ||
          colwidth.length !== colspan ||
          !colwidth.every((width) => wholeIn(width, 0, maxColumnWidth)))
      )
        // 0 is a column with no width of its own, as the editor writes it under a merged cell.
        throw new RangeError(
          `A cell's column widths are null, or one width in pixels (0 for none, up to ${maxColumnWidth}) per column it spans.`,
        );
    }),
  );
  const problems = TableMap.get(table).problems ?? [];
  const shape = problems.find((each) => each.type !== "colwidth mismatch");
  if (shape !== undefined)
    throw new RangeError(
      `A table's cells do not make a rectangle (${shape.type.replace("_", " ")}).`,
    );
  if (problems.length > 0)
    throw new RangeError("Every cell in a table's column gives it the same width, or none does.");
}
