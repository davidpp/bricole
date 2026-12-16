// HTML and plain-text exports of one tab, as strings: no DOM, so the same code runs in tests and in
// the page. The HTML file is self-contained, with a small stylesheet, the document's language and
// fonts, and nothing that runs.
import type { Mark, Node } from "prosemirror-model";
import { TableMap } from "prosemirror-tables";
import { type ChartDefinition, type ChartSources, chartRows, renderChart } from "./chart";
import { fonts, type Settings } from "./document";
import { csvTable, exhibitOf } from "./exhibits";
import { fromMarkdown } from "./markdown";
import { isReference } from "@bricole/sdk/server";
import { safeHref } from "./schema";

/**
 * What an export needs from outside the document: a file's bytes or text, where another artifact
 * opens, and a diagram the page drew. Each is optional; without it the export writes words in its
 * place.
 */
export type Assets = {
  /** A picture to show, as a URL the exported file can hold (a data: URL for a standalone file). */
  fileUrl?(file: string): string | undefined;
  /** A CSV file's text, for a chart whose rows are a file. */
  fileText?(file: string): string | undefined;
  /** Where another artifact opens, from its `bricole://` reference. */
  artifactUrl?(ref: string): string | undefined;
  /** A diagram drawn as SVG, by block id. */
  diagram?(block: string): string | undefined;
};

/** A chart as SVG, or the reason it cannot be drawn. */
export function chartSvg(
  chart: Node,
  assets: Assets,
  colors: "css" | "print",
): { svg: string } | { problem: string } {
  const definition = chart.attrs["definition"] as ChartDefinition;
  const sources = chart.attrs["sources"] as ChartSources;
  const rows = chartRows(definition, sources, (file) => assets.fileText?.(file));
  if ("problem" in rows) return rows;
  return { svg: renderChart(definition, rows.rows, { colors, cited: rows.cited }) };
}

/** A chip's words, as text shows it. */
export function chipText(chip: Node): string {
  const a = chip.attrs;
  switch (chip.type.name) {
    case "mention":
      return `@${String(a["name"])}`;
    case "date":
      return String(a["value"]);
    case "dropdown":
      return String(a["value"] ?? "—");
    case "tab_link":
    case "artifact_link":
      return String(a["title"]);
    default:
      return "";
  }
}

const escape = (text: string) => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

function attrs(values: Record<string, string | number | null | undefined>): string {
  return Object.entries(values)
    .filter(
      (entry): entry is [string, string | number] => entry[1] !== null && entry[1] !== undefined,
    )
    .map(([name, value]) => ` ${name}="${escape(String(value))}"`)
    .join("");
}

function markTags(mark: Mark): [string, string] {
  switch (mark.type.name) {
    case "link": {
      const href = mark.attrs["href"];
      return safeHref(href) ? [`<a${attrs({ href })}>`, "</a>"] : ["", ""];
    }
    case "strong":
      return ["<strong>", "</strong>"];
    case "em":
      return ["<em>", "</em>"];
    case "underline":
      return ["<u>", "</u>"];
    case "strike":
      return ["<s>", "</s>"];
    case "code":
      return ["<code>", "</code>"];
    case "highlight":
      return [`<mark${attrs({ "data-color": mark.attrs["color"] as string })}>`, "</mark>"];
    case "color":
      return [`<span${attrs({ "data-color": mark.attrs["color"] as string })}>`, "</span>"];
    default:
      return ["", ""];
  }
}

function chipHtml(chip: Node, assets: Assets): string {
  const words = escape(chipText(chip));
  switch (chip.type.name) {
    case "date":
      return `<time${attrs({ class: "chip", datetime: String(chip.attrs["value"]) })}>${words}</time>`;
    case "tab_link":
      return `<a${attrs({ class: "chip", href: `#tab-${String(chip.attrs["tab"])}` })}>${words}</a>`;
    case "artifact_link": {
      const ref = String(chip.attrs["ref"]);
      const href = isReference(ref) ? assets.artifactUrl?.(ref) : undefined;
      return href !== undefined && safeHref(href)
        ? `<a${attrs({ class: "chip", href })}>${words}</a>`
        : `<span class="chip">${words}</span>`;
    }
    default:
      return `<span class="chip">${words}</span>`;
  }
}

function inlineHtml(block: Node, assets: Assets = {}): string {
  let out = "";
  block.forEach((child) => {
    let html = child.isText
      ? escape(child.text ?? "")
      : child.type.name === "hard_break"
        ? "<br>"
        : chipHtml(child, assets);
    for (const mark of child.marks.toReversed()) {
      const [open, close] = markTags(mark);
      html = open + html + close;
    }
    out += html;
  });
  return out;
}

const style = (node: Node) =>
  node.attrs["align"] ? `text-align: ${String(node.attrs["align"])}` : null;

function figureStyle(node: Node): string | null {
  const width = node.attrs["width"] as number | null;
  const align = node.attrs["align"] as string | null;
  const parts = [
    width === null ? "" : `width: ${width}%`,
    align === "center" ? "margin-inline: auto" : align === "right" ? "margin-left: auto" : "",
  ].filter(Boolean);
  return parts.length ? parts.join("; ") : null;
}

const captionHtml = (node: Node) =>
  node.attrs["caption"] ? `<figcaption>${escape(String(node.attrs["caption"]))}</figcaption>` : "";

function blockHtml(node: Node, headings: readonly Node[], assets: Assets = {}): string {
  const inner = () => {
    let out = "";
    node.forEach((child) => (out += blockHtml(child, headings, assets)));
    return out;
  };
  const id = (node.attrs["id"] as string | null | undefined) ?? null;
  switch (node.type.name) {
    case "paragraph":
      return `<p${attrs({ id, style: style(node) })}>${inlineHtml(node, assets)}</p>\n`;
    case "heading": {
      const level = Number(node.attrs["level"]);
      return `<h${level}${attrs({ id, style: style(node) })}>${inlineHtml(node, assets)}</h${level}>\n`;
    }
    case "blockquote":
      return `<blockquote${attrs({ id })}>\n${inner()}</blockquote>\n`;
    case "callout":
      return `<aside${attrs({ id, class: "callout", "data-tone": node.attrs["tone"] as string })}>\n${inner()}</aside>\n`;
    case "instructions":
      return `<aside${attrs({ id, class: "instructions" })}>\n<p class="instructions-label">Instructions for agents</p>\n${inner()}</aside>\n`;
    case "pending":
      return `<p${attrs({ id, class: "pending" })}>${escape(String(node.attrs["intent"]))}</p>\n`;
    case "toggle": {
      let summary = "";
      let body = "";
      node.forEach((child, _, index) => {
        if (index === 0) summary = inlineHtml(child, assets);
        else body += blockHtml(child, headings, assets);
      });
      return `<details${attrs({ id })}>\n<summary>${summary}</summary>\n${body}</details>\n`;
    }
    case "toc":
      return `<nav${attrs({ id, class: "toc" })}>\n<ul>\n${headings
        .map(
          (heading) =>
            `<li${attrs({ "data-level": Number(heading.attrs["level"]) })}><a${attrs({ href: `#${String(heading.attrs["id"])}` })}>${escape(heading.textContent)}</a></li>\n`,
        )
        .join("")}</ul>\n</nav>\n`;
    case "horizontal_rule":
      return `<hr${attrs({ id })}>\n`;
    case "image": {
      const src = assets.fileUrl?.(String(node.attrs["file"]));
      const alt = String(node.attrs["alt"]);
      const picture =
        src === undefined
          ? `<p class="missing">${escape(alt || "Image")}</p>`
          : `<img${attrs({ src, alt })}>`;
      return `<figure${attrs({ id, class: "image", style: figureStyle(node) })}>${picture}${captionHtml(node)}</figure>\n`;
    }
    case "attachment":
      return `<p${attrs({ id, class: "attachment" })}>${escape(String(node.attrs["name"]))}</p>\n`;
    case "chart": {
      const drawn = chartSvg(node, assets, "print");
      const body = "svg" in drawn ? drawn.svg : `<p class="missing">${escape(drawn.problem)}</p>`;
      return `<figure${attrs({ id, class: "chart", style: figureStyle(node) })}>${body}${captionHtml(node)}</figure>\n`;
    }
    case "diagram": {
      const svg = assets.diagram?.(String(id));
      const body =
        svg ?? `<pre><code class="language-mermaid">${escape(node.textContent)}</code></pre>`;
      return `<figure${attrs({ id, class: "diagram", style: figureStyle(node) })}>${body}${captionHtml(node)}</figure>\n`;
    }
    case "code_block": {
      const language = node.attrs["language"] as string | null;
      const exhibit = exhibitOf(node);
      if (exhibit === "csv") {
        const table = csvTable(node.textContent);
        if (table !== undefined)
          return `<div${attrs({ id, class: "csv" })}>\n${blockHtml(table, headings, assets)}</div>\n`;
      }
      if (exhibit === "markdown")
        return `<div${attrs({ id, class: "exhibit" })}>\n${bodyHtml(fromMarkdown(node.textContent), assets)}</div>\n`;
      if (exhibit === "formula")
        return `<div${attrs({ id, class: "formula" })}><code>${escape(node.textContent)}</code></div>\n`;
      if (exhibit === "prompt")
        return `<blockquote${attrs({ id, class: "prompt" })}><p class="label">Prompt</p><p>${escape(node.textContent).replace(/\n/g, "<br>")}</p></blockquote>\n`;
      return `<pre${attrs({ id })}><code${attrs({ class: language ? `language-${language}` : null })}>${escape(node.textContent)}</code></pre>\n`;
    }
    case "bullet_list":
      return `<ul${attrs({ id })}>\n${inner()}</ul>\n`;
    case "ordered_list": {
      const start = Number(node.attrs["start"]);
      return `<ol${attrs({ id, start: start === 1 ? null : start })}>\n${inner()}</ol>\n`;
    }
    case "list_item": {
      const checked = node.attrs["checked"] as boolean | null;
      const box =
        checked === null ? "" : `<input type="checkbox" disabled${checked ? " checked" : ""}> `;
      return `<li${attrs({ id, class: checked === null ? null : "check" })}>${box}${inner()}</li>\n`;
    }
    case "table":
      return `<table${attrs({ id, "data-width": node.attrs["width"] as string })}>\n${columns(node)}<tbody>\n${inner()}</tbody>\n</table>\n`;
    case "table_row":
      return `<tr>${inner()}</tr>\n`;
    case "table_header":
    case "table_cell": {
      const tag = node.type.name === "table_header" ? "th" : "td";
      const span = (name: string) =>
        Number(node.attrs[name]) > 1 ? Number(node.attrs[name]) : null;
      return `<${tag}${attrs({ colspan: span("colspan"), rowspan: span("rowspan"), "data-color": node.attrs["background"] as string | null, style: style(node) })}>${inner()}</${tag}>`;
    }
    default:
      return escape(node.textContent);
  }
}

/** A table's column widths, as the editor's resizing set them, or nothing when none is set. */
function columns(table: Node): string {
  const map = TableMap.get(table);
  const widths: (number | null)[] = Array.from({ length: map.width }, () => null);
  for (let at = 0; at < map.map.length; at++) {
    const offset = map.map[at] ?? 0;
    const rect = map.findCell(offset);
    const colwidth = table.nodeAt(offset)?.attrs["colwidth"] as number[] | null | undefined;
    const column = at % map.width;
    const width = colwidth?.[column - rect.left];
    // 0 is a column with no width of its own, as the editor writes it under a merged cell.
    if (widths[column] === null && typeof width === "number" && width > 0) widths[column] = width;
  }
  if (widths.every((width) => width === null)) return "";
  return `<colgroup>${widths.map((width) => `<col${attrs({ style: width === null ? null : `width: ${width}px` })}>`).join("")}</colgroup>\n`;
}

/** The tab's headings 1 to 3, in order: what a table of contents lists. */
export function contents(doc: Node): Node[] {
  const found: Node[] = [];
  doc.descendants((node) => {
    if (node.type.name === "heading" && Number(node.attrs["level"]) <= 3 && node.textContent.trim())
      found.push(node);
    return node.isBlock && !node.isTextblock;
  });
  return found;
}

/** The tab's body as HTML fragments, one per block. */
export function bodyHtml(doc: Node, assets: Assets = {}): string {
  const headings = contents(doc);
  let out = "";
  doc.forEach((block) => (out += blockHtml(block, headings, assets)));
  return out;
}

const sheet = `
body { margin: 0 auto; max-width: 46rem; padding: 3rem 1.5rem; line-height: 1.6; font-family: var(--text); color: #15171a; }
body.wide { max-width: 72rem; }
h1, h2, h3, h4, h5, h6 { font-family: var(--heading); line-height: 1.25; }
pre { background: #f6f7f8; padding: 1rem; overflow-x: auto; border-radius: 8px; }
code { font-family: ${fonts.mono}; font-size: 0.92em; }
blockquote { margin-left: 0; padding-left: 1rem; border-left: 3px solid #cfd1d6; color: #50555c; }
.callout { border: 1px solid #cfd1d6; border-radius: 8px; padding: 0.25rem 1rem; background: #f6f7f8; }
.instructions { border: 1px dashed #9aa0a8; border-radius: 8px; padding: 0.25rem 1rem; }
.instructions-label { font-size: 0.8em; font-weight: 600; color: #50555c; }
.pending { color: #6b7178; font-style: italic; }
table { border-collapse: collapse; } table[data-width="flexible"], table[data-width="full"] { width: 100%; } th, td { border: 1px solid #cfd1d6; padding: 0.4rem 0.6rem; vertical-align: top; }
th p, td p { margin: 0; } li.check { list-style: none; }
figure { margin: 1.5rem 0; } figure img, figure svg { display: block; max-width: 100%; height: auto; }
figcaption { font-size: 0.875em; color: #50555c; margin-top: 0.5rem; } .missing { color: #6b7178; font-style: italic; }
.formula { text-align: center; margin: 1.25rem 0; font-family: ui-monospace, monospace; } .exhibit { border-left: 3px solid #cfd1d6; padding-left: 1rem; }
.prompt .label { font-size: 0.75em; text-transform: uppercase; letter-spacing: 0.04em; color: #50555c; margin: 0; }
.chip { border-radius: 4px; padding: 0 0.25em; background: #eef0f2; }
mark { background: #fbe9a6; } [data-color="red"] { color: #b42318; } [data-color="orange"] { color: #b54708; }
[data-color="green"] { color: #17613f; } [data-color="blue"] { color: #1d4ed8; } [data-color="purple"] { color: #6d28d9; }
mark[data-color="green"] { background: #d3f0dd; color: inherit; } mark[data-color="blue"] { background: #dbe7fb; color: inherit; }
mark[data-color="purple"] { background: #eadff8; color: inherit; } mark[data-color="pink"] { background: #f9dcea; color: inherit; }
mark[data-color="gray"] { background: #e9eaec; color: inherit; }
td[data-color], th[data-color] { color: inherit; } td[data-color="gray"], th[data-color="gray"] { background: #eef0f2; }
td[data-color="red"], th[data-color="red"] { background: #fbe4e2; } td[data-color="orange"], th[data-color="orange"] { background: #fcebd9; }
td[data-color="yellow"], th[data-color="yellow"] { background: #fbf1cc; } td[data-color="green"], th[data-color="green"] { background: #dcf1e3; }
td[data-color="blue"], th[data-color="blue"] { background: #dde8fb; } td[data-color="purple"], th[data-color="purple"] { background: #ece2f8; }
`;

/** One tab as a standalone HTML file. */
export function toHtml(doc: Node, title: string, settings: Settings, assets: Assets = {}): string {
  return `<!doctype html>
<html lang="${escape(settings.lang)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)}</title>
<style>:root { --text: ${fonts[settings.textFont]}; --heading: ${fonts[settings.headingFont]}; }${sheet}</style>
</head>
<body${settings.wide ? ' class="wide"' : ""}>
${bodyHtml(doc, assets)}</body>
</html>
`;
}

/** One tab as plain text: a blank line between blocks, list items marked, tables tab-separated. */
export function toText(doc: Node): string {
  const lines: string[] = [];
  const walk = (node: Node, prefix: string) => {
    switch (node.type.name) {
      case "bullet_list":
      case "ordered_list":
        node.forEach((item, _, index) => {
          const checked = item.attrs["checked"] as boolean | null;
          const marker =
            checked !== null
              ? checked
                ? "[x] "
                : "[ ] "
              : node.type.name === "ordered_list"
                ? `${Number(node.attrs["start"]) + index}. `
                : "- ";
          item.forEach((child, __, k) => walk(child, k === 0 ? prefix + marker : prefix + "  "));
        });
        return;
      case "table":
        node.forEach((row) => {
          const cells: string[] = [];
          row.forEach((cell) => cells.push(cell.textContent));
          lines.push(prefix + cells.join("\t"));
        });
        return;
      case "toc":
        for (const heading of contents(doc)) lines.push(prefix + heading.textContent);
        return;
      case "horizontal_rule":
        lines.push(prefix + "———");
        return;
      case "pending":
        lines.push(prefix + `[${String(node.attrs["intent"])}]`);
        return;
      case "image": {
        const caption = String(node.attrs["caption"]);
        lines.push(prefix + `[Image: ${String(node.attrs["alt"]) || "no description"}]`);
        if (caption) lines.push(prefix + caption);
        return;
      }
      case "attachment":
        lines.push(prefix + `[File: ${String(node.attrs["name"])}]`);
        return;
      case "chart": {
        const title = (node.attrs["definition"] as { title?: unknown } | null)?.title;
        lines.push(prefix + `[Chart${typeof title === "string" ? `: ${title}` : ""}]`);
        if (node.attrs["caption"]) lines.push(prefix + String(node.attrs["caption"]));
        return;
      }
      default:
        if (node.isTextblock) {
          let text = "";
          node.forEach(
            (child) =>
              (text += child.isText
                ? child.text
                : child.type.name === "hard_break"
                  ? "\n"
                  : chipText(child)),
          );
          lines.push(prefix + text);
        } else node.forEach((child) => walk(child, prefix));
    }
  };
  doc.forEach((block) => {
    walk(block, "");
    lines.push("");
  });
  return lines.join("\n").replace(/\n+$/, "\n");
}
