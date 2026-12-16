// Markdown in and out of the document. Reading uses mdast with GFM; writing is this file's own
// serializer. What CommonMark and GFM have no syntax for is written in the forms GitHub reads:
// callouts as `> [!NOTE]` alerts, toggles as <details>, underline as <u>, highlight as
// <mark data-color> (a bare <mark> is yellow, the default, and is how yellow is written), text
// colour as <span data-color>, the table of contents as <!-- toc -->, a pending block as
// <!-- pending: its intent -->, and agent instructions as a `> [!AGENT]` alert. A picture alone on
// its line is an image block, `![alt](blob/<file> "caption")`, and a link to a file alone on its line
// an attachment, `[name](blob/<file>)`; a Mermaid fence is a diagram and a `chart` fence holds a
// chart's JSON. Chips are links with their own schemes: `[@Name](mention:act_…)`,
// `[2026-12-04](date:2026-12-04)`, `[Done](dropdown:To%20do|Doing|Done)`, `[Plan](tab:<tab id>)`
// and `[Title](bricole://art_…)`, a Bricole artifact reference. Alignment, cell
// colours, merged cells, table widths and block ids have no Markdown form: a block that comes back
// unchanged from Markdown keeps its node (mergeMarkdown), so they survive an edit elsewhere.
import type {
  Definition,
  Nodes,
  PhrasingContent,
  Root,
  RootContent,
  Table as MdTable,
} from "mdast";
import { fromMarkdown as parseMdast } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";
import { Fragment, type Mark, type Node } from "prosemirror-model";
import { type Step, Transform } from "prosemirror-transform";
import { TableMap } from "prosemirror-tables";
import { diffSequence, editSteps, type Merged, mergeVersions } from "./diff";
import {
  actorPattern,
  type CalloutTone,
  calloutTones,
  highlightColors,
  idPattern,
  isDate,
  isStoredRef,
  maxAlt,
  maxCaption,
  maxChipText,
  maxFileName,
  maxIntent,
  maxOptions,
  newId,
  safeHref,
  schema,
  textColors,
} from "./schema";

const nodes = schema.nodes;
const marks = schema.marks;
const node = (name: string) => {
  const type = nodes[name];
  if (type === undefined) throw new Error(`The schema has no ${name}.`);
  return type;
};
const mark = (name: string) => {
  const type = marks[name];
  if (type === undefined) throw new Error(`The schema has no ${name} mark.`);
  return type;
};

// ---------------------------------------------------------------------------------------------
// Markdown in

type Context = {
  definitions: Map<string, Definition>;
  /** Blocks a `<?block key?>` line stands for, as an agent's content names them. */
  keyed?: ReadonlyMap<string, () => Node>;
};

function textNode(text: string, active: readonly Mark[]): Node[] {
  return text === "" ? [] : [schema.text(text, active)];
}

const openTag = /^<(u|mark|span)(\s[^>]*)?>$/i;
const closeTag = /^<\/(u|mark|span)\s*>$/i;
const colorOf = (attributes: string | undefined) =>
  /data-color\s*=\s*"([a-z]+)"/i.exec(attributes ?? "")?.[1]?.toLowerCase();

/** Inline content with `active` marks applied; inline HTML for u, mark and span opens and closes marks. */
function inline(
  children: readonly PhrasingContent[],
  active: readonly Mark[],
  ctx: Context,
): Node[] {
  const out: Node[] = [];
  let current: readonly Mark[] = active;
  const stack: { tag: string; mark: Mark | null }[] = [];
  for (const child of children) {
    switch (child.type) {
      case "text":
        out.push(...textNode(child.value, current));
        break;
      case "strong":
        out.push(...inline(child.children, mark("strong").create().addToSet(current), ctx));
        break;
      case "emphasis":
        out.push(...inline(child.children, mark("em").create().addToSet(current), ctx));
        break;
      case "delete":
        out.push(...inline(child.children, mark("strike").create().addToSet(current), ctx));
        break;
      case "inlineCode":
        out.push(...textNode(child.value, mark("code").create().addToSet(current)));
        break;
      case "break":
        out.push(node("hard_break").create());
        break;
      case "link": {
        const chip = chipOf(child.url, plainText(child));
        if (chip !== undefined) {
          out.push(chip);
          break;
        }
        const set = safeHref(child.url)
          ? mark("link").create({ href: child.url }).addToSet(current)
          : current;
        out.push(...inline(child.children, set, ctx));
        break;
      }
      case "linkReference": {
        const url = ctx.definitions.get(child.identifier.toLowerCase())?.url;
        const set = safeHref(url) ? mark("link").create({ href: url }).addToSet(current) : current;
        out.push(...inline(child.children, set, ctx));
        break;
      }
      case "image":
      case "imageReference": {
        // Images arrive with S4; until then the picture is kept as a link to it.
        const url = child.type === "image" ? child.url : ctx.definitions.get(child.identifier)?.url;
        const label = child.alt ?? url ?? "image";
        const set = safeHref(url) ? mark("link").create({ href: url }).addToSet(current) : current;
        out.push(...textNode(label, set));
        break;
      }
      case "footnoteReference":
        out.push(...textNode(`[^${child.identifier}]`, current));
        break;
      case "html": {
        const value = child.value.trim();
        const open = openTag.exec(value);
        const close = closeTag.exec(value);
        const key = /^<\?block ([A-Za-z0-9_-]{1,40})\?>$/.exec(value)?.[1];
        const keyed = key === undefined ? undefined : ctx.keyed?.get(key);
        if (keyed !== undefined) {
          const made = keyed();
          // A block's key inside a line of words: the line is kept as words and the block follows.
          if (made.isInline) out.push(made);
          else out.push(...textNode(value, current));
        } else if (/^<br\s*\/?>$/i.test(value)) out.push(node("hard_break").create());
        else if (open?.[1] !== undefined) {
          const tag = open[1].toLowerCase();
          const color = colorOf(open[2]);
          let added: Mark | null = null;
          if (tag === "u") added = mark("underline").create();
          else if (tag === "mark")
            added = mark("highlight").create({
              color: (highlightColors as readonly (string | undefined)[]).includes(color)
                ? color
                : "yellow",
            });
          else if ((textColors as readonly (string | undefined)[]).includes(color))
            added = mark("color").create({ color });
          stack.push({ tag, mark: added });
          if (added !== null) current = added.addToSet(current);
        } else if (close?.[1] !== undefined) {
          const tag = close[1].toLowerCase();
          const at = stack.findLastIndex((entry) => entry.tag === tag);
          if (at === -1) out.push(...textNode(child.value, current));
          else {
            const [entry] = stack.splice(at, 1);
            if (entry?.mark) current = entry.mark.removeFromSet(current);
          }
        } else out.push(...textNode(child.value, current));
        break;
      }
      default:
        // Any other inline node (a GFM extension this app does not model) is kept as its text.
        out.push(...textNode(plainText(child), current));
    }
  }
  return out;
}

/** A chip a link's destination names, with the link's words as its name or value. */
function chipOf(url: string, words: string): Node | undefined {
  const scheme = /^([a-z]+):/.exec(url)?.[1];
  try {
    if (scheme === "mention") {
      const person = url.slice("mention:".length);
      const name = words.replace(/^@/, "").trim().slice(0, maxChipText) || "someone";
      return node("mention").create({ person: actorPattern.test(person) ? person : null, name });
    }
    if (scheme === "date") {
      const value = url.slice("date:".length);
      return isDate(value) ? node("date").create({ value }) : undefined;
    }
    if (scheme === "dropdown") {
      const options = url
        .slice("dropdown:".length)
        .split("|")
        .map((option) => decodeURIComponent(option).trim())
        .filter((option, i, all) => option !== "" && all.indexOf(option) === i)
        .slice(0, maxOptions)
        .map((option) => option.slice(0, maxChipText));
      if (options.length === 0) return undefined;
      const value = words.trim();
      return node("dropdown").create({ options, value: options.includes(value) ? value : null });
    }
    if (scheme === "tab") {
      const tab = url.slice("tab:".length);
      return idPattern.test(tab)
        ? node("tab_link").create({ tab, title: words.trim().slice(0, maxChipText) })
        : undefined;
    }
    if (scheme === "bricole" && isStoredRef(url))
      return node("artifact_link").create({ ref: url, title: words.trim().slice(0, maxChipText) });
  } catch {
    return undefined;
  }
  return undefined;
}

/** A file this document holds, as Markdown names it: `blob/<file id>`. */
const blobPattern = /^blob\/([A-Za-z0-9_-]{1,40})$/;

function plainText(value: Nodes): string {
  if ("value" in value && typeof value.value === "string") return value.value;
  if ("children" in value) return (value.children as Nodes[]).map(plainText).join("");
  return "";
}

const ids = () => ({ id: newId() });
const paragraph = (content: Node[], attrs: Record<string, unknown> = {}) =>
  node("paragraph").create({ ...ids(), ...attrs }, content);

const detailsOpen = /^<details[^>]*>\s*(?:<summary>([\s\S]*?)<\/summary>)?\s*$/i;
const detailsClose = /^<\/details>\s*$/i;

/** Block-level mdast children as blocks, gathering <details> … </details> into toggles. */
function blocks(children: readonly RootContent[], ctx: Context): Node[] {
  const out: Node[] = [];
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    if (child === undefined) continue;
    if (child.type === "html") {
      const open = detailsOpen.exec(child.value.trim());
      if (open !== null) {
        let depth = 1;
        let end = i + 1;
        for (; end < children.length; end++) {
          const next = children[end];
          if (next?.type !== "html") continue;
          if (detailsOpen.test(next.value.trim())) depth++;
          else if (detailsClose.test(next.value.trim()) && --depth === 0) break;
        }
        if (end < children.length) {
          const summary = inlineMarkdown(open[1] ?? "", ctx);
          const body = blocks(children.slice(i + 1, end), ctx);
          out.push(node("toggle").create(ids(), [paragraph(summary), ...body]));
          i = end;
          continue;
        }
      }
    }
    out.push(...readBlock(child, ctx));
  }
  return out;
}

/** A line of words with keyed chips in it, each `<?block key?>` made by its key. */
function keyedLine(line: string, ctx: Context): Node[] {
  const out: Node[] = [];
  const parts = line.split(/(<\?block [A-Za-z0-9_-]{1,40}\?>)/);
  for (const part of parts) {
    const key = /^<\?block ([A-Za-z0-9_-]{1,40})\?>$/.exec(part)?.[1];
    const keyed = key === undefined ? undefined : ctx.keyed?.get(key);
    const made = keyed?.();
    if (made?.isInline) out.push(made);
    else if (part.trim() === "") out.push(...textNode(part, []));
    else {
      // inlineMarkdown trims, so the spaces around words stay as text of their own.
      out.push(...textNode(/^\s*/.exec(part)?.[0] ?? "", []));
      out.push(...inlineMarkdown(part, ctx));
      out.push(...textNode(/\s*$/.exec(part)?.[0] ?? "", []));
    }
  }
  return out;
}

/** Inline Markdown of a <summary>, parsed on its own. */
function inlineMarkdown(source: string, ctx: Context): Node[] {
  const tree = parse(source.trim());
  const first = tree.children[0];
  return first?.type === "paragraph"
    ? inline(first.children, [], ctx)
    : textNode(source.trim(), []);
}

function readBlock(child: RootContent, ctx: Context): Node[] {
  switch (child.type) {
    case "paragraph": {
      const [only] = child.children;
      if (child.children.length === 1 && only?.type === "image") {
        const file = blobPattern.exec(only.url)?.[1];
        if (file !== undefined)
          return [
            node("image").create({
              ...ids(),
              file,
              alt: (only.alt ?? "").slice(0, maxAlt),
              caption: (only.title ?? "").slice(0, maxCaption),
            }),
          ];
      }
      if (child.children.length === 1 && only?.type === "link") {
        const file = blobPattern.exec(only.url)?.[1];
        const name = plainText(only).trim().slice(0, maxFileName);
        if (file !== undefined)
          return [node("attachment").create({ ...ids(), file, name: name || file })];
      }
      return [paragraph(inline(child.children, [], ctx))];
    }
    case "heading":
      return [
        node("heading").create({ ...ids(), level: child.depth }, inline(child.children, [], ctx)),
      ];
    case "thematicBreak":
      return [node("horizontal_rule").create(ids())];
    case "code": {
      if (child.lang === "mermaid")
        return [
          node("diagram").create(ids(), child.value === "" ? [] : [schema.text(child.value)]),
        ];
      if (child.lang === "chart") {
        const chart = chartFromJson(child.value);
        if (chart !== undefined) return [chart];
      }
      return [
        node("code_block").create(
          { ...ids(), language: /^[\w#+.-]{1,32}$/.test(child.lang ?? "") ? child.lang : null },
          child.value === "" ? [] : [schema.text(child.value)],
        ),
      ];
    }
    case "blockquote": {
      const first = child.children[0];
      const lead = first?.type === "paragraph" ? first.children[0] : undefined;
      const alert = lead?.type === "text" ? /^\[!([A-Za-z]+)\][ \t]*\n?/.exec(lead.value) : null;
      const word = alert?.[1]?.toLowerCase();
      const tone = word as CalloutTone | undefined;
      if (lead?.type === "text" && first?.type === "paragraph" && alert && word === "agent") {
        const rest = { ...lead, value: lead.value.slice(alert[0].length) };
        const content = [
          ...(rest.value === "" && first.children.length === 1
            ? []
            : [paragraph(inline([rest, ...first.children.slice(1)], [], ctx))]),
          ...blocks(child.children.slice(1), ctx),
        ];
        return [node("instructions").create(ids(), content.length ? content : [paragraph([])])];
      }
      if (
        lead?.type === "text" &&
        first?.type === "paragraph" &&
        alert &&
        tone &&
        calloutTones.includes(tone)
      ) {
        const rest = { ...lead, value: lead.value.slice(alert[0].length) };
        const content = [
          ...(rest.value === "" && first.children.length === 1
            ? []
            : [paragraph(inline([rest, ...first.children.slice(1)], [], ctx))]),
          ...blocks(child.children.slice(1), ctx),
        ];
        return [
          node("callout").create({ ...ids(), tone }, content.length ? content : [paragraph([])]),
        ];
      }
      const content = blocks(child.children, ctx);
      return [node("blockquote").create(ids(), content.length ? content : [paragraph([])])];
    }
    case "list": {
      const items = child.children.map((item) => {
        const content = blocks(item.children, ctx);
        if (content[0]?.type !== nodes["paragraph"]) content.unshift(paragraph([]));
        return node("list_item").create(
          { ...ids(), checked: typeof item.checked === "boolean" ? item.checked : null },
          content,
        );
      });
      return [
        child.ordered
          ? node("ordered_list").create({ ...ids(), start: child.start ?? 1 }, items)
          : node("bullet_list").create(ids(), items),
      ];
    }
    case "table":
      return [readTable(child, ctx)];
    case "html": {
      const value = child.value.trim();
      if (/^<!--\s*toc\s*-->$/i.test(value)) return [node("toc").create(ids())];
      const pending = /^<!--\s*pending:([\s\S]*?)-->$/i.exec(value);
      if (pending !== null)
        return [
          node("pending").create({
            ...ids(),
            intent: unescapeIntent(pending[1] ?? "").slice(0, maxIntent),
          }),
        ];
      const key = /^<\?block ([A-Za-z0-9_-]{1,40})\?>$/.exec(value)?.[1];
      const keyed = key === undefined ? undefined : ctx.keyed?.get(key);
      if (keyed !== undefined) {
        const made = keyed();
        return [made.isInline ? paragraph([made]) : made];
      }
      // A line that starts with a key is HTML to CommonMark: a line of words and chips, such as a
      // byline `<?block asof?> · <?block me?>`, is read back into one.
      if (/<\?block [A-Za-z0-9_-]{1,40}\?>/.test(value) && !value.includes("\n\n"))
        return [paragraph(keyedLine(value, ctx))];
      if (/^<hr\s*\/?>$/i.test(value)) return [node("horizontal_rule").create(ids())];
      // Other HTML is kept as its source text: the document runs no HTML.
      return [paragraph(textNode(child.value, []))];
    }
    case "definition":
      return [];
    case "footnoteDefinition":
      return [paragraph([schema.text(`[^${child.identifier}]: `)]), ...blocks(child.children, ctx)];
    default: {
      const text = plainText(child);
      return text === "" ? [] : [paragraph([schema.text(text)])];
    }
  }
}

/** The attributes a chart fence's JSON may carry. */
const chartKeys = ["definition", "sources", "caption", "width", "align"];

/** A chart from a `chart` fence's JSON, or undefined when it is not one (the fence stays code). */
function chartFromJson(text: string): Node | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const attrs = value as Record<string, unknown>;
  if (Object.keys(attrs).some((key) => !chartKeys.includes(key))) return undefined;
  try {
    const chart = node("chart").create({ ...attrs, id: newId() });
    chart.check();
    return chart;
  } catch {
    return undefined;
  }
}

/** A chart's attributes as a fence's JSON: what Markdown carries of it, all of it but its id. */
export function chartJson(chart: Node): string {
  const { id: _, ...rest } = chart.attrs;
  return JSON.stringify(rest, null, 2);
}

function readTable(child: MdTable, ctx: Context): Node {
  const width = Math.max(...child.children.map((row) => row.children.length));
  const rows = child.children.map((row, r) => {
    const cells = [];
    for (let c = 0; c < width; c++) {
      const cell = row.children[c];
      const align = child.align?.[c] ?? null;
      cells.push(
        node(r === 0 ? "table_header" : "table_cell").create({ align }, [
          paragraph(cell ? inline(cell.children, [], ctx) : []),
        ]),
      );
    }
    return node("table_row").create(null, cells);
  });
  return node("table").create(ids(), rows);
}

function parse(source: string): Root {
  return parseMdast(source, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] });
}

/**
 * A whole tab from Markdown, every block with a new id. A line `<?block key?>` alone stands for the
 * block `keyed` makes for that key, as an agent's content names pending blocks.
 */
export function fromMarkdown(source: string, keyed?: ReadonlyMap<string, () => Node>): Node {
  const tree = parse(source);
  const definitions = new Map<string, Definition>();
  const collect = (value: Nodes) => {
    if (value.type === "definition") definitions.set(value.identifier.toLowerCase(), value);
    if ("children" in value) for (const child of value.children as Nodes[]) collect(child);
  };
  collect(tree);
  const content = blocks(tree.children, { definitions, ...(keyed ? { keyed } : {}) });
  return node("doc").create(null, content.length ? content : [paragraph([])]);
}

// ---------------------------------------------------------------------------------------------
// Markdown out

/** An intent in an HTML comment: one line, and never the `-->` that would end it early. */
const escapeIntent = (intent: string) =>
  intent.replace(/\s+/g, " ").replace(/--/g, "\u2010\u2010").trim();
const unescapeIntent = (text: string) => text.replace(/\s+/g, " ").trim();

/** Backslash-escapes what Markdown would read as syntax, so text comes back as the same text. */
function escapeText(text: string, lineStart: boolean): string {
  let out = text.replace(/[\\`*_[\]<>~|&]/g, "\\$&");
  if (lineStart)
    out = out.replace(
      /^(\s*)([#>+=-]|\d+[.)])/,
      (_, space: string, lead: string) => space + lead.replace(/[#>+=.)-]/, "\\$&"),
    );
  return out;
}

const markOrder = ["link", "color", "highlight", "underline", "strike", "strong", "em", "code"];
const rank = (m: Mark) => markOrder.indexOf(m.type.name);

function openMark(m: Mark): string {
  switch (m.type.name) {
    case "link":
      return "[";
    case "color":
      return `<span data-color="${String(m.attrs["color"])}">`;
    case "highlight":
      return m.attrs["color"] === "yellow"
        ? "<mark>"
        : `<mark data-color="${String(m.attrs["color"])}">`;
    case "underline":
      return "<u>";
    case "strike":
      return "~~";
    case "strong":
      return "**";
    case "em":
      return "*";
    default:
      return "";
  }
}
function closeMark(m: Mark): string {
  switch (m.type.name) {
    case "link":
      return `](${String(m.attrs["href"]).replace(/[()\s]/g, encodeURIComponent)})`;
    case "color":
      return "</span>";
    case "highlight":
      return "</mark>";
    case "underline":
      return "</u>";
    default:
      return openMark(m);
  }
}

function codeSpan(text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longest + 1);
  const pad = text.startsWith("`") || text.endsWith("`") || /^ .* $/.test(text) ? " " : "";
  return fence + pad + text + pad + fence;
}

const words = (value: unknown) => escapeText(String(value ?? ""), false);

/** A chip as the link Markdown reads back as the same chip. */
function chipMarkdown(chip: Node): string {
  const a = chip.attrs;
  switch (chip.type.name) {
    case "mention":
      return `[@${words(a["name"])}](mention:${String(a["person"] ?? "")})`;
    case "date":
      return `[${String(a["value"])}](date:${String(a["value"])})`;
    case "dropdown":
      return `[${words(a["value"])}](dropdown:${(a["options"] as string[]).map(encodeURIComponent).join("|")})`;
    case "tab_link":
      return `[${words(a["title"])}](tab:${String(a["tab"])})`;
    case "artifact_link":
      return `[${words(a["title"])}](${String(a["ref"])})`;
    default:
      return "";
  }
}

/** A link destination Markdown reads back whole: angle brackets when it holds a space or parenthesis. */
const destination = (url: string) => (/[\s()<>]/.test(url) ? `<${url}>` : url);

/** A textblock's inline content as Markdown; hard breaks become `breakWith`. */
export function inlineToMarkdown(block: Node, breakWith = "\\\n"): string {
  let out = "";
  const stack: Mark[] = [];
  const children: Node[] = [];
  // Markdown reads as the tab stands before its open suggestions: suggested words are left out,
  // and words a suggestion would delete stay (src/doc/suggest.ts).
  block.forEach((child) => {
    if (!child.marks.some((m) => m.type.name === "suggest_insert")) children.push(child);
  });
  const closeTo = (keep: readonly Mark[]) => {
    let at = stack.findIndex((open) => !open.isInSet(keep));
    if (at === -1) at = stack.length;
    let closing = "";
    while (stack.length > at) closing += closeMark(stack.pop() as Mark);
    return closing;
  };
  children.forEach((child, index) => {
    const wanted = child.marks
      .filter((m) => m.type.name !== "code" && m.type.name !== "suggest_delete")
      .toSorted((a, b) => rank(a) - rank(b));
    let text = "";
    if (child.isText) {
      const code = child.marks.some((m) => m.type.name === "code");
      text = code
        ? codeSpan(child.text ?? "")
        : escapeText(child.text ?? "", out === "" || out.endsWith("\n"));
    } else if (child.type.name === "hard_break") text = breakWith;
    else text = chipMarkdown(child);
    // Whitespace at a run's edges goes outside its delimiters, where CommonMark reads them as marks.
    const lead = /^[ \t]*/.exec(text)?.[0] ?? "";
    const closing = closeTo(wanted);
    let body = text;
    if (closing !== "") {
      const trail = /[ \t]*$/.exec(out)?.[0] ?? "";
      out = out.slice(0, out.length - trail.length) + closing + trail;
    }
    const opening = wanted.filter((m) => !m.isInSet(stack));
    if (opening.length && child.isText && lead !== "" && lead !== text) {
      out += lead;
      body = text.slice(lead.length);
    }
    for (const m of opening) {
      out += openMark(m);
      stack.push(m);
    }
    out += body;
    if (index === children.length - 1) {
      const trail = /[ \t]*$/.exec(out)?.[0] ?? "";
      out = out.slice(0, out.length - trail.length) + closeTo([]) + trail;
    }
  });
  return out;
}

const indent = (lines: readonly string[], first: string, rest: string) =>
  lines.map((line, i) => (line === "" ? "" : (i === 0 ? first : rest) + line));

function blockLines(block: Node): string[] {
  switch (block.type.name) {
    case "paragraph":
      return inlineToMarkdown(block).split("\n");
    case "heading":
      return ["#".repeat(Number(block.attrs["level"])) + " " + inlineToMarkdown(block, " ")];
    case "horizontal_rule":
      return ["---"];
    case "toc":
      return ["<!-- toc -->"];
    case "pending":
      return ["<!-- pending: " + escapeIntent(String(block.attrs["intent"])) + " -->"];
    case "instructions":
      return quote(["[!AGENT]", ...childBlocks(block)]);
    case "image": {
      const caption = String(block.attrs["caption"]);
      const title = caption === "" ? "" : ` "${caption.replace(/["\\]/g, "\\$&")}"`;
      return [
        `![${escapeText(String(block.attrs["alt"]), false)}](${destination(`blob/${String(block.attrs["file"])}`)}${title})`,
      ];
    }
    case "attachment":
      return [
        `[${escapeText(String(block.attrs["name"]), false)}](blob/${String(block.attrs["file"])})`,
      ];
    case "chart":
      return fenced("chart", chartJson(block));
    case "diagram":
      return fenced("mermaid", block.textContent);
    case "code_block":
      return fenced(String(block.attrs["language"] ?? ""), block.textContent);
    case "blockquote":
      return quote(childBlocks(block));
    case "callout":
      return quote(["[!" + String(block.attrs["tone"]).toUpperCase() + "]", ...childBlocks(block)]);
    case "toggle": {
      const [summary, ...body] = childrenOf(block);
      return [
        "<details>",
        "<summary>" + (summary ? inlineToMarkdown(summary, " ") : "") + "</summary>",
        ...body.flatMap((child) => ["", ...blockLines(child)]),
        "",
        "</details>",
      ];
    }
    case "bullet_list":
    case "ordered_list":
      return list(block);
    case "table":
      return tableLines(block);
    default:
      return [block.textContent];
  }
}

/** Text in a code fence long enough that no run of backticks inside it ends it. */
function fenced(info: string, text: string): string[] {
  const longest = Math.max(2, ...(text.match(/`{3,}/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longest + 1);
  return [fence + info, ...(text === "" ? [] : text.split("\n")), fence];
}

function childrenOf(block: Node): Node[] {
  const out: Node[] = [];
  block.forEach((child) => out.push(child));
  return out;
}

/** A container's blocks as lines, a blank line between blocks. */
function childBlocks(block: Node): string[] {
  return childrenOf(block).flatMap((child, i) => [...(i ? [""] : []), ...blockLines(child)]);
}

function quote(lines: readonly string[]): string[] {
  return lines.map((line) => (line === "" ? ">" : "> " + line));
}

function list(block: Node): string[] {
  const ordered = block.type.name === "ordered_list";
  const start = Number(block.attrs["start"] ?? 1);
  const items = childrenOf(block);
  // A list is tight when every item is one paragraph, perhaps with a nested list after it.
  const tight = items.every((item) =>
    childrenOf(item).every((child, i) => i === 0 || child.type.name.endsWith("_list")),
  );
  return items.flatMap((item, i) => {
    const marker = ordered ? `${start + i}. ` : "- ";
    const box = item.attrs["checked"] === null ? "" : item.attrs["checked"] ? "[x] " : "[ ] ";
    const parts = childrenOf(item);
    const lines = parts.flatMap((child, k) => [...(k && !tight ? [""] : []), ...blockLines(child)]);
    if (lines.length === 0) lines.push("");
    lines[0] = box + (lines[0] ?? "");
    const pad = " ".repeat(marker.length);
    return [
      ...(i && !tight ? [""] : []),
      ...indent(lines, marker, pad).map((line, k) =>
        k === 0 && line === "" ? marker.trimEnd() : line,
      ),
    ];
  });
}

const pipeRow = (cells: readonly string[]) => "| " + cells.join(" | ") + " |";

/** A table as GFM pipe rows. Merged cells repeat nothing: the cells they cover are left empty. */
export function tableLines(tableNode: Node): string[] {
  const map = TableMap.get(tableNode);
  const rows: string[][] = [];
  const aligns: (string | null)[] = [];
  for (let r = 0; r < map.height; r++) {
    const row: string[] = [];
    for (let c = 0; c < map.width; c++) {
      const offset = map.map[r * map.width + c] ?? 0;
      const cell = tableNode.nodeAt(offset);
      const rect = map.findCell(offset);
      const own = rect.left === c && rect.top === r;
      if (r === 0)
        aligns.push(cell && own ? ((cell.attrs["align"] as string | null) ?? null) : null);
      row.push(
        cell && own
          ? childrenOf(cell)
              .map((p) => inlineToMarkdown(p, "<br>"))
              .join("<br>")
          : "",
      );
    }
    rows.push(row);
  }
  const rule = aligns.map((align) =>
    align === "center" ? ":---:" : align === "right" ? "---:" : align === "left" ? ":---" : "---",
  );
  const [head = [], ...body] = rows;
  return [pipeRow(head), pipeRow(rule), ...body.map(pipeRow)];
}

/** One top-level block as Markdown, without a trailing newline. */
export function blockMarkdown(block: Node): string {
  return blockLines(block).join("\n");
}

/** A whole tab as Markdown: its blocks, a blank line between them. */
export function toMarkdown(doc: Node): string {
  return childrenOf(doc).map(blockMarkdown).join("\n\n") + "\n";
}

/**
 * The tab after its Markdown source was edited. A block whose Markdown is unchanged keeps its old
 * node, with its id and everything Markdown cannot hold. A changed block that stands where an old
 * block of the same type stood keeps that block's id and what Markdown cannot hold, and the same
 * goes inside it, for the items of a list, the blocks of a quote and the cells of a table, so links
 * and comments to any of them hold.
 */
export function mergeMarkdown(previous: Node, source: string): Node {
  const merged = mergeChildren(childrenOf(previous), childrenOf(fromMarkdown(source)));
  return node("doc").create(null, Fragment.fromArray(merged));
}

/**
 * The tab after its Markdown source was edited, when the tab moved on since `base`, the tab the
 * source was written from: others' edits to it since then are in `current`. The source's changes
 * from `base` and the others' changes from `base` merge where they do not overlap, down to the
 * characters of a paragraph: two people who edited different words of one paragraph both keep
 * theirs. Where they overlap, both versions stay, the source's after the others' (mergeVersions).
 */
export function rebaseMarkdown(base: Node, current: Node, source: string): Merged {
  const merged = mergeMarkdown(base, source);
  if (current.eq(base)) return { doc: merged, conflicts: [] };
  return mergeVersions(base, merged, current);
}

/**
 * What leaving the Markdown source view does to the tab: `source` was written from `start`, the
 * tab's Markdown when it stood at `base`, and the tab is `current` now. Answers the steps that make
 * `current` hold the source's edits and nothing else: none when the text is unchanged, never a step
 * that drops what others changed meanwhile, and each as small as the edit. `conflicts` names the
 * blocks both changed, kept twice for the person to choose.
 */
export function sourceEdit(
  base: Node,
  current: Node,
  start: string,
  source: string,
): { steps: Step[]; conflicts: string[] } {
  if (source === start) return { steps: [], conflicts: [] };
  const { doc, conflicts } = rebaseMarkdown(base, current, source);
  return { steps: editSteps(current, doc), conflicts };
}

/** sourceEdit's steps alone. */
export function sourceSteps(base: Node, current: Node, start: string, source: string): Step[] {
  return sourceEdit(base, current, start, source).steps;
}

/** Names a node by type and Markdown, so an unchanged node is found among its siblings. */
function markdownKey(block: Node): string {
  if (block.type.name !== "list_item") return block.type.name + "\n" + blockMarkdown(block);
  const checked = block.attrs["checked"];
  return `list_item\n${checked === null ? "" : checked ? "[x] " : "[ ] "}${childBlocks(block).join("\n")}`;
}

/** A text's pairs of neighbouring characters, each with how often it occurs. */
function charPairs(text: string): Map<string, number> {
  const out = new Map<string, number>();
  for (let i = 0; i + 1 < text.length; i++) {
    const pair = text.slice(i, i + 2);
    out.set(pair, (out.get(pair) ?? 0) + 1);
  }
  return out;
}

/**
 * How alike an old text and a new one are, from 0 to 1, by their pairs of neighbouring characters:
 * the share they have in common, or the share of the old text's that the new one kept (against at
 * least half the new one's), whichever is more. An item that grew up to twice its length keeps its
 * id; a short new one is not like an old one for the few pairs it shares with it, nor a long new
 * one like a short old one.
 */
function likeness(old: string, next: string): number {
  if (old === next) return 1;
  const [x, y] = [charPairs(old), charPairs(next)];
  let shared = 0;
  for (const [pair, n] of x) shared += Math.min(n, y.get(pair) ?? 0);
  const [a, b] = [Math.max(1, old.length - 1), Math.max(1, next.length - 1)];
  // Kept counts against at least half the new text, so "Go" is not "Good compost".
  return Math.max((2 * shared) / (a + b), shared / Math.max(a, b / 2));
}

/** How alike a changed node's text must be to an old one's for it to keep that node's id. */
const alike = 0.5;

/**
 * Pairs the old items left over between two anchors with the new ones there: each new item with
 * the most alike old one of its kind, when they are alike enough, most alike first. When both
 * sides left the same number, of matching kinds, they pair by place, each pair still alike enough
 * when `threshold` asks for it. Answers new index → old index.
 */
function pairLeftovers(
  olds: readonly number[],
  news: readonly number[],
  key: (side: "old" | "new", index: number) => string,
  fits: (oldIndex: number, newIndex: number) => boolean,
  threshold: number,
): Map<number, number> {
  const pairs = new Map<number, number>();
  if (
    olds.length === news.length &&
    news.every(
      (n, k) =>
        fits(olds[k] as number, n) &&
        likeness(key("old", olds[k] as number), key("new", n)) >= threshold,
    )
  ) {
    news.forEach((n, k) => pairs.set(n, olds[k] as number));
    return pairs;
  }
  const scored: { o: number; n: number; score: number }[] = [];
  for (const n of news)
    for (const o of olds)
      if (fits(o, n)) scored.push({ o, n, score: likeness(key("old", o), key("new", n)) });
  const used = new Set<number>();
  for (const { o, n, score } of scored.toSorted((p, q) => q.score - p.score)) {
    if (score < Math.max(threshold, alike)) break;
    if (used.has(o) || pairs.has(n)) continue;
    used.add(o);
    pairs.set(n, o);
  }
  return pairs;
}

/**
 * A block's text for likeness: what it says, without the Markdown that gives its type, so a new
 * short item is not taken for an edited one by the `- [ ] ` they share. A block with no text, an
 * image or a rule, is its Markdown.
 */
const textKey = (block: Node) => block.textContent || markdownKey(block);

/** A block that is a run of text, a paragraph, heading or list item, rather than holds blocks. */
const textual = (block: Node | undefined) =>
  block !== undefined && (block.isTextblock || block.type.name === "list_item");

/**
 * Old siblings matched to parsed ones: unchanged first, wherever they moved; then each changed one
 * with an old one of its type left over between the same unchanged neighbours, when their text is
 * alike enough. Anything else is new, with a new id: an id moved onto other content would carry
 * comments and links to the wrong place, and a block the source moved and changed comes back as a
 * new one, the old one removed.
 */
function mergeChildren(old: readonly Node[], parsed: readonly Node[]): Node[] {
  const unused = new Map<string, number[]>();
  old.forEach((block, i) => {
    const key = markdownKey(block);
    unused.set(key, [...(unused.get(key) ?? []), i]);
  });
  const taken = new Set<number>();
  const same = parsed.map((block) => {
    const at = unused.get(markdownKey(block))?.shift();
    if (at !== undefined) taken.add(at);
    return at;
  });
  const keys = { old: old.map(textKey), new: parsed.map(textKey) };
  const pairs = new Map<number, number>();
  const fits = (oldAt: number, newAt: number) => old[oldAt]?.type === parsed[newAt]?.type;
  for (let i = 0; i < parsed.length;) {
    if (same[i] !== undefined) {
      i++;
      continue;
    }
    let end = i;
    while (end < parsed.length && same[end] === undefined) end++;
    const low = same[i - 1] ?? -1;
    const high = same[end] ?? old.length;
    // Neighbours that swapped places leave no gap between them to pair in.
    if (low < high) {
      const olds = old.map((_, k) => k).filter((k) => k > low && k < high && !taken.has(k));
      const news = parsed.map((_, k) => k).slice(i, end);
      // A list, quote or table standing alone between the same neighbours is the old one, however
      // much its items changed: they are paired on their own text below it.
      const structural = olds.length === 1 && news.length === 1 && !textual(old[olds[0] as number]);
      for (const [n, o] of pairLeftovers(
        olds,
        news,
        (side, k) => keys[side][k] ?? "",
        fits,
        structural ? 0 : alike,
      )) {
        taken.add(o);
        pairs.set(n, o);
      }
    }
    i = end;
  }
  return parsed.map((block, i) => {
    const kept = same[i];
    if (kept !== undefined) return old[kept] as Node;
    const paired = pairs.get(i);
    return paired === undefined ? block : mergeNode(old[paired] as Node, block);
  });
}

/** Attributes Markdown has no syntax for, taken from the node a changed node replaces. */
const unwritten = ["id", "align", "width", "crop"];

/** A changed node, keeping the old one's id and what Markdown cannot hold, down to its children. */
function mergeNode(old: Node, parsed: Node): Node {
  if (parsed.type.name === "table") return mergeTable(old, parsed);
  const attrs = { ...parsed.attrs };
  // A chart's fence writes all of it but its id.
  const kept = parsed.type.name === "chart" ? ["id"] : unwritten;
  for (const name of kept) if (name in attrs) attrs[name] = old.attrs[name];
  // A diagram's caption and an attachment's size have no Markdown either.
  if (parsed.type.name === "diagram") attrs["caption"] = old.attrs["caption"];
  if (parsed.type.name === "attachment" && parsed.attrs["file"] === old.attrs["file"])
    attrs["size"] = old.attrs["size"];
  const content = parsed.isTextblock
    ? parsed.content
    : Fragment.fromArray(mergeChildren(childrenOf(old), childrenOf(parsed)));
  return parsed.type.create(attrs, content, parsed.marks);
}

/**
 * A changed table. Markdown writes a merged cell at its top-left and leaves the cells it covers
 * empty, so a table whose grid is the same size keeps its cells, spans, colours and widths, each
 * cell taking the text at its top-left; the header row also takes the alignment the Markdown gives
 * each column. A table that gained or lost rows or columns, or has text where a merged cell
 * covers the grid, is regrown (regrowTable).
 */
function mergeTable(old: Node, parsed: Node): Node {
  const map = TableMap.get(old);
  const rows = childrenOf(parsed);
  const regrown = () => evenWidths(regrowTable(old, parsed));
  if (rows.length !== map.height || rows.some((row) => row.childCount !== map.width))
    return regrown();
  // Text typed where a merged cell covers the grid has no cell to go to: the cells are split.
  for (let at = 0; at < map.map.length; at++) {
    const rect = map.findCell(map.map[at] ?? 0);
    const top = Math.floor(at / map.width);
    const left = at % map.width;
    const own = rect.top === top && rect.left === left;
    if (!own && rows[top]?.maybeChild(left)?.textContent) return regrown();
  }
  const merged: Node[] = [];
  old.forEach((row, rowOffset) => {
    const cells: Node[] = [];
    row.forEach((cell, cellOffset) => {
      const rect = map.findCell(rowOffset + 1 + cellOffset);
      const source = rows[rect.top]?.maybeChild(rect.left);
      if (source === null || source === undefined) {
        cells.push(cell);
        return;
      }
      const attrs = rect.top === 0 ? { ...cell.attrs, align: source.attrs["align"] } : cell.attrs;
      cells.push(
        cell.type.create(
          attrs,
          Fragment.fromArray(mergeChildren(childrenOf(cell), childrenOf(source))),
        ),
      );
    });
    merged.push(row.type.create(row.attrs, cells));
  });
  return evenWidths(old.type.create(old.attrs, merged));
}

const cellText = (cell: Node | null | undefined) =>
  cell
    ? childrenOf(cell)
        .map((p) => inlineToMarkdown(p, "<br>"))
        .join("<br>")
    : "";

const range = (from: number, to: number) => Array.from({ length: to - from }, (_, k) => from + k);
const column = (grid: readonly string[][], c: number) => grid.map((row) => row[c] ?? "").join("\n");

/**
 * Lines up two lists of rows or columns, each given as its cells' text: unchanged ones by a longest
 * common run, the rest between them by place or likeness (pairLeftovers). Answers new → old.
 */
function lineUp(olds: readonly string[], news: readonly string[]): Map<number, number> {
  const pairs = new Map<number, number>();
  let i = 0;
  let j = 0;
  const end = { from: olds.length, to: olds.length, at: news.length, end: news.length };
  for (const hunk of [...diffSequence(olds, news, (a, b) => a === b), end]) {
    for (; i < hunk.from; i++, j++) pairs.set(j, i);
    for (const [n, o] of pairLeftovers(
      range(hunk.from, hunk.to),
      range(hunk.at, hunk.end),
      (side, k) => (side === "old" ? olds[k] : news[k]) ?? "",
      () => true,
      0,
    ))
      pairs.set(n, o);
    i = hunk.to;
    j = hunk.end;
  }
  return pairs;
}

/**
 * A table the source gave other rows or columns, or text where a merged cell covers the grid. Its
 * rows and columns are lined up with the old ones by their text, and each cell that survived keeps
 * its colour, alignment and the ids of its paragraphs; each column keeps its width. Merged cells
 * are split: Markdown has no way to say where their new edges go.
 */
function regrowTable(old: Node, parsed: Node): Node {
  const map = TableMap.get(old);
  const oldCell = (r: number, c: number) => {
    const offset = map.map[r * map.width + c] ?? 0;
    return { cell: old.nodeAt(offset), rect: map.findCell(offset) };
  };
  const oldGrid = Array.from({ length: map.height }, (_row, r) =>
    Array.from({ length: map.width }, (_cell, c) => {
      const { cell, rect } = oldCell(r, c);
      return rect.top === r && rect.left === c ? cellText(cell) : "";
    }),
  );
  const newGrid = childrenOf(parsed).map((row) => childrenOf(row).map(cellText));
  const width = Math.max(0, ...newGrid.map((row) => row.length));
  const rowsTo = lineUp(
    oldGrid.map((row) => row.join("\n")),
    newGrid.map((row) => row.join("\n")),
  );
  const colsTo = lineUp(
    Array.from({ length: map.width }, (_, c) => column(oldGrid, c)),
    Array.from({ length: width }, (_, c) => column(newGrid, c)),
  );
  // A column keeps the width any of its old cells gave it; a new column has none.
  const widthOf = (c: number): number | null => {
    for (let r = 0; r < map.height; r++) {
      const { cell, rect } = oldCell(r, c);
      const widths = cell?.attrs["colwidth"] as number[] | null | undefined;
      const value = widths?.[c - rect.left];
      if (typeof value === "number" && value > 0) return value;
    }
    return null;
  };
  const rows = childrenOf(parsed).map((row, r) => {
    const oldRow = rowsTo.get(r);
    const cells = childrenOf(row).map((cell, c) => {
      const oldCol = colsTo.get(c);
      const colwidth = oldCol === undefined ? null : widthOf(oldCol);
      const attrs = { ...cell.attrs, colwidth: colwidth === null ? null : [colwidth] };
      if (oldRow === undefined || oldCol === undefined)
        return cell.type.create(attrs, cell.content);
      const { cell: was, rect } = oldCell(oldRow, oldCol);
      if (!was) return cell.type.create(attrs, cell.content);
      const keep = {
        ...attrs,
        background: was.attrs["background"],
        ...(r === 0 ? {} : { align: was.attrs["align"] }),
      };
      const own = rect.top === oldRow && rect.left === oldCol;
      return cell.type.create(
        keep,
        own ? Fragment.fromArray(mergeChildren(childrenOf(was), childrenOf(cell))) : cell.content,
      );
    });
    return row.type.create(row.attrs, cells);
  });
  return old.type.create(old.attrs, rows);
}

/**
 * The table with each column at one width: a cell that gives its column another width, or none,
 * takes the width most of the column has, as the editor's fixTables does. A write refuses a table
 * whose column widths disagree, and an older table may hold one.
 */
function evenWidths(table: Node): Node {
  const problems = (TableMap.get(table).problems ?? []).filter(
    (each) => each.type === "colwidth mismatch",
  );
  if (problems.length === 0) return table;
  const tr = new Transform(node("doc").create(null, table));
  for (const problem of problems)
    if (problem.type === "colwidth mismatch")
      tr.setNodeAttribute(problem.pos + 1, "colwidth", problem.colwidth);
  return tr.doc.child(0);
}
