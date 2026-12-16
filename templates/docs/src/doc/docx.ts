// The whole document as a Word file (.docx), every tab in order, built here as WordprocessingML in a
// stored ZIP: no DOM and no library, so the page and the agent tools write the same file. Pictures
// come from the caller (`picture`): an image's bytes, a chart drawn as SVG or PNG, a diagram the
// page drew. What has no picture is written as words in its place: a diagram as its source, a
// formula as its TeX, an attachment as its name.
import type { Mark, Node } from "prosemirror-model";
import { TableMap } from "prosemirror-tables";
import { csvTable, exhibitOf } from "./exhibits";
import { chipText, contents } from "./export";
import { fromMarkdown } from "./markdown";
import { placeholderPng } from "./placeholder";
import { safeHref } from "./schema";
import { zip, type ZipEntry } from "./zip";

export type Picture = {
  bytes: Uint8Array;
  type: "png" | "jpeg" | "gif" | "svg";
  /** Its size in pixels, for the shape of the box it is drawn in. */
  width: number;
  height: number;
  /** Names the same bytes wherever they appear, such as a file's id: the file holds them once. */
  key?: string;
};

export type DocxTab = { title: string; parent: string | null; doc: Node };

export type DocxInput = {
  title: string;
  lang: string;
  tabs: readonly DocxTab[];
  /** A picture for an image, chart or diagram block, or undefined to write words instead. */
  picture?(block: Node): Picture | undefined;
  /** Where another artifact opens, from its `bricole://` reference. */
  artifactUrl?(ref: string): string | undefined;
};

/** The text width of a Letter page with one-inch margins, in EMU (914400 per inch). */
const textWidth = 6.5 * 914400;
const emuPerPixel = 9525;

const escape = (text: string) =>
  text
    // Characters XML 1.0 cannot hold at all.
    .replace(/[\p{Cc}\uFFFE\uFFFF]/gu, (char) => ("\t\n\r".includes(char) ? char : ""))
    .replace(/[&<>"]/g, (char) => `&#${char.charCodeAt(0)};`);

/** What a picture block is, in words: "Chart: <its title>". */
function nameOf(node: Node): string {
  const kind =
    node.type.name === "chart" ? "Chart" : node.type.name === "diagram" ? "Diagram" : "Image";
  const title = (node.attrs["definition"] as { title?: unknown } | null)?.title;
  return typeof title === "string" && title.trim() !== "" ? `${kind}: ${title}` : kind;
}

const highlights: Record<string, string> = {
  yellow: "yellow",
  green: "green",
  blue: "cyan",
  purple: "magenta",
  pink: "magenta",
  gray: "lightGray",
};
const inks: Record<string, string> = {
  red: "B42318",
  orange: "B54708",
  green: "17613F",
  blue: "1D4ED8",
  purple: "6D28D9",
};
const shades: Record<string, string> = {
  gray: "EEF0F2",
  red: "FBE4E2",
  orange: "FCEBD9",
  yellow: "FBF1CC",
  green: "DCF1E3",
  blue: "DDE8FB",
  purple: "ECE2F8",
};
const jc = (align: unknown) =>
  align === "center"
    ? "center"
    : align === "right"
      ? "right"
      : align === "justify"
        ? "both"
        : align === "left"
          ? "left"
          : null;

class Writer {
  private readonly relations: string[] = [];
  readonly media: ZipEntry[] = [];
  private nextRelation = 10;
  private nextPicture = 1;
  /** The relationships of each keyed picture already in the file. */
  private readonly embedded = new Map<string, { embed: string; fallback: string }>();
  /** One numbering instance per ordered list, so each starts again at its own start. */
  readonly numbering: { id: number; ordered: boolean; start: number }[] = [];
  readonly input: DocxInput;

  constructor(input: DocxInput) {
    this.input = input;
  }

  relationsXml(): string {
    return this.relations.join("");
  }

  private relate(type: string, target: string, external = false): string {
    const id = `rId${this.nextRelation++}`;
    this.relations.push(
      `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${escape(target)}"${external ? ' TargetMode="External"' : ""}/>`,
    );
    return id;
  }

  // -- inline ------------------------------------------------------------------------------

  private run(text: string, marks: readonly Mark[]): string {
    const props: string[] = [];
    for (const mark of marks) {
      switch (mark.type.name) {
        case "strong":
          props.push("<w:b/>");
          break;
        case "em":
          props.push("<w:i/>");
          break;
        case "underline":
          props.push('<w:u w:val="single"/>');
          break;
        case "strike":
          props.push("<w:strike/>");
          break;
        case "code":
          props.push('<w:rStyle w:val="CodeChar"/>');
          break;
        case "highlight":
          props.push(
            `<w:highlight w:val="${highlights[String(mark.attrs["color"])] ?? "yellow"}"/>`,
          );
          break;
        case "color":
          props.push(`<w:color w:val="${inks[String(mark.attrs["color"])] ?? "000000"}"/>`);
          break;
        case "link":
          props.push('<w:rStyle w:val="Hyperlink"/>');
          break;
      }
    }
    // Word wants run properties in schema order: style first.
    props.sort((a, b) => (a.startsWith("<w:rStyle") ? -1 : b.startsWith("<w:rStyle") ? 1 : 0));
    const rPr = props.length ? `<w:rPr>${props.join("")}</w:rPr>` : "";
    return `<w:r>${rPr}<w:t xml:space="preserve">${escape(text)}</w:t></w:r>`;
  }

  inline(block: Node, extraMarks: readonly Mark[] = []): string {
    let out = "";
    block.forEach((child) => {
      const marks = [...extraMarks, ...child.marks];
      let xml: string;
      if (child.isText) xml = this.run(child.text ?? "", marks);
      else if (child.type.name === "hard_break") xml = "<w:r><w:br/></w:r>";
      else if (child.type.name === "artifact_link") {
        const url = this.input.artifactUrl?.(String(child.attrs["ref"]));
        xml =
          url !== undefined && safeHref(url)
            ? `<w:hyperlink r:id="${this.relate("hyperlink", url, true)}">${this.run(chipText(child), marks)}</w:hyperlink>`
            : this.run(chipText(child), marks);
      } else xml = this.run(chipText(child), marks);
      const link = child.marks.find((mark) => mark.type.name === "link");
      const href = link?.attrs["href"];
      if (link !== undefined && typeof href === "string" && /^(https?:|mailto:)/i.test(href))
        xml = `<w:hyperlink r:id="${this.relate("hyperlink", href, true)}">${xml}</w:hyperlink>`;
      out += xml;
    });
    return out;
  }

  paragraph(
    content: string,
    props: { style?: string; align?: unknown; numbering?: [number, number]; keep?: boolean } = {},
  ): string {
    const pPr: string[] = [];
    if (props.style) pPr.push(`<w:pStyle w:val="${props.style}"/>`);
    if (props.keep) pPr.push("<w:keepNext/>");
    if (props.numbering)
      pPr.push(
        `<w:numPr><w:ilvl w:val="${props.numbering[1]}"/><w:numId w:val="${props.numbering[0]}"/></w:numPr>`,
      );
    const align = jc(props.align);
    if (align) pPr.push(`<w:jc w:val="${align}"/>`);
    return `<w:p>${pPr.length ? `<w:pPr>${pPr.join("")}</w:pPr>` : ""}${content}</w:p>`;
  }

  // -- pictures ----------------------------------------------------------------------------

  private drawing(picture: Picture, node: Node): string {
    const n = this.nextPicture++;
    let found = picture.key === undefined ? undefined : this.embedded.get(picture.key);
    if (found === undefined) {
      const name = `media/picture${n}.${picture.type === "jpeg" ? "jpg" : picture.type}`;
      this.media.push({ name: `word/${name}`, data: picture.bytes });
      const embed = this.relate("image", name);
      let fallback = embed;
      if (picture.type === "svg") {
        const png = `media/picture${n}-fallback.png`;
        // Word 2016 and earlier draw this instead of the SVG; a Worker cannot rasterize it.
        const ratio = Math.max(1, picture.height) / Math.max(1, picture.width);
        const lines = [nameOf(node), "Open in Word 365, or in the original doc, to see it."];
        this.media.push({ name: `word/${png}`, data: placeholderPng(lines, 360, 360 * ratio) });
        fallback = this.relate("image", png);
      }
      found = { embed, fallback };
      if (picture.key !== undefined) this.embedded.set(picture.key, found);
    }
    const { embed, fallback } = found;
    const svg =
      picture.type === "svg"
        ? `<a:extLst><a:ext uri="{96DAC541-7B7A-43D3-8B79-37D633B846F1}"><asvg:svgBlip xmlns:asvg="http://schemas.microsoft.com/office/drawing/2016/SVG/main" r:embed="${embed}"/></a:ext></a:extLst>`
        : "";
    const crop = node.attrs["crop"] as
      | { x: number; y: number; w: number; h: number }
      | null
      | undefined;
    const shown = {
      width: picture.width * (crop?.w ?? 1),
      height: picture.height * (crop?.h ?? 1),
    };
    const percent = (node.attrs["width"] as number | null | undefined) ?? null;
    const natural = Math.max(1, shown.width) * emuPerPixel;
    const cx = Math.round(
      Math.min(textWidth * ((percent ?? 100) / 100), percent === null ? natural : Infinity),
    );
    const cy = Math.round((cx * Math.max(1, shown.height)) / Math.max(1, shown.width));
    const srcRect =
      crop === null || crop === undefined
        ? ""
        : `<a:srcRect l="${Math.round(crop.x * 100000)}" t="${Math.round(crop.y * 100000)}" r="${Math.round((1 - crop.x - crop.w) * 100000)}" b="${Math.round((1 - crop.y - crop.h) * 100000)}"/>`;
    const described = String(node.attrs["alt"] ?? node.attrs["caption"] ?? "");
    const alt = escape(described || node.type.name !== "chart" ? described : nameOf(node));
    return `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${n}" name="Picture ${n}" descr="${alt}"/><wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="${n}" name="Picture ${n}" descr="${alt}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${fallback}">${svg}</a:blip>${srcRect}<a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
  }

  private figure(node: Node, words: () => string): string {
    const picture = this.input.picture?.(node);
    const caption = String(node.attrs["caption"] ?? "");
    const body =
      picture === undefined
        ? words()
        : this.paragraph(this.drawing(picture, node), {
            align: node.attrs["align"] ?? "center",
            keep: caption !== "",
          });
    return body + (caption ? this.paragraph(this.run(caption, []), { style: "Caption" }) : "");
  }

  // -- blocks ------------------------------------------------------------------------------

  private codeLines(text: string, style: string): string {
    const runs = text
      .split("\n")
      .map((line, i) => `${i ? "<w:r><w:br/></w:r>" : ""}${this.run(line, [])}`)
      .join("");
    return this.paragraph(runs, { style });
  }

  blocks(parent: Node, headings: readonly Node[], style?: string, level = 0): string {
    let out = "";
    parent.forEach((child) => (out += this.block(child, headings, style, level)));
    return out;
  }

  block(node: Node, headings: readonly Node[], style?: string, level = 0): string {
    const align = node.attrs["align"];
    switch (node.type.name) {
      case "paragraph":
        return this.paragraph(this.inline(node), { ...(style ? { style } : {}), align });
      case "heading":
        return this.paragraph(this.inline(node), {
          style: `Heading${Math.min(6, Number(node.attrs["level"]))}`,
          align,
        });
      case "blockquote":
        return this.blocks(node, headings, "Quote", level);
      case "callout":
        return this.blocks(node, headings, "Callout", level);
      case "instructions":
        return (
          this.paragraph(this.run("Instructions for agents", []), { style: "CalloutLabel" }) +
          this.blocks(node, headings, "Callout", level)
        );
      case "toggle": {
        let out = "";
        node.forEach((child, _, index) => {
          out +=
            index === 0
              ? this.paragraph(this.inline(child, []), { style: "ToggleSummary" })
              : this.block(child, headings, style, level);
        });
        return out;
      }
      case "pending":
        return this.paragraph(this.run(String(node.attrs["intent"]), []), { style: "Pending" });
      case "toc":
        return headings
          .map((heading) =>
            this.paragraph(this.run(heading.textContent, []), {
              style: `TOC${Math.min(3, Number(heading.attrs["level"]))}`,
            }),
          )
          .join("");
      case "horizontal_rule":
        return this.paragraph("", { style: "Rule" });
      case "code_block": {
        const exhibit = exhibitOf(node);
        if (exhibit === "csv") {
          const table = csvTable(node.textContent);
          if (table !== undefined) return this.table(table, headings);
        }
        if (exhibit === "markdown")
          return this.blocks(fromMarkdown(node.textContent), headings, style, level);
        if (exhibit === "prompt")
          return (
            this.paragraph(this.run("Prompt", []), { style: "CalloutLabel" }) +
            this.codeLines(node.textContent, "Callout")
          );
        return this.codeLines(node.textContent, exhibit === "formula" ? "Formula" : "Code");
      }
      case "diagram":
        return this.figure(node, () => this.codeLines(node.textContent, "Code"));
      case "image":
        return this.figure(node, () =>
          this.paragraph(
            this.run(`[Image: ${String(node.attrs["alt"]) || "no description"}]`, []),
            {
              style: "Pending",
            },
          ),
        );
      case "chart":
        return this.figure(node, () => {
          return this.paragraph(this.run(`[${nameOf(node)}]`, []), {
            style: "Pending",
          });
        });
      case "attachment":
        return this.paragraph(this.run(`Attachment: ${String(node.attrs["name"])}`, []), {
          style: "Pending",
        });
      case "bullet_list":
      case "ordered_list":
        return this.list(node, headings, level);
      case "table":
        return this.table(node, headings);
      default:
        return this.paragraph(this.run(node.textContent, []));
    }
  }

  private list(list: Node, headings: readonly Node[], level: number): string {
    const ordered = list.type.name === "ordered_list";
    const id = this.numbering.length + 1;
    this.numbering.push({ id, ordered, start: Number(list.attrs["start"] ?? 1) });
    let out = "";
    list.forEach((item) => {
      const checked = item.attrs["checked"] as boolean | null;
      item.forEach((child, _, index) => {
        if (index === 0 && child.isTextblock) {
          const box = checked === null ? "" : this.run(checked ? "☑ " : "☐ ", []);
          out += this.paragraph(
            box + this.inline(child),
            checked === null
              ? { numbering: [id, Math.min(level, 8)] as [number, number] }
              : { style: "CheckItem" },
          );
        } else if (child.type.name === "bullet_list" || child.type.name === "ordered_list")
          out += this.list(child, headings, level + 1);
        else out += this.block(child, headings, "ListContinue", level);
      });
    });
    return out;
  }

  private table(table: Node, headings: readonly Node[]): string {
    const map = TableMap.get(table);
    const columns = Math.round(textWidth / 635 / map.width); // twips: 1 EMU = 1/635 twip
    const grid = `<w:tblGrid>${Array.from({ length: map.width }, () => `<w:gridCol w:w="${columns}"/>`).join("")}</w:tblGrid>`;
    let rows = "";
    for (let r = 0; r < map.height; r++) {
      let cells = "";
      for (let c = 0; c < map.width;) {
        const offset = map.map[r * map.width + c] ?? 0;
        const rect = map.findCell(offset);
        const cell = table.nodeAt(offset);
        const span = rect.right - rect.left;
        if (cell === null) break;
        const props: string[] = [`<w:tcW w:w="${columns * span}" w:type="dxa"/>`];
        if (span > 1) props.push(`<w:gridSpan w:val="${span}"/>`);
        if (rect.bottom - rect.top > 1)
          props.push(rect.top === r ? '<w:vMerge w:val="restart"/>' : "<w:vMerge/>");
        const shade = shades[String(cell.attrs["background"])];
        if (shade) props.push(`<w:shd w:val="clear" w:color="auto" w:fill="${shade}"/>`);
        const header = cell.type.name === "table_header";
        const body =
          rect.top === r
            ? (() => {
                let out = "";
                cell.forEach((child) => {
                  out +=
                    child.type.name === "paragraph"
                      ? this.paragraph(
                          this.inline(
                            child,
                            header ? [child.type.schema.marks["strong"]!.create()] : [],
                          ),
                          { align: cell.attrs["align"] ?? child.attrs["align"] },
                        )
                      : this.block(child, headings);
                });
                return out || this.paragraph("");
              })()
            : this.paragraph("");
        cells += `<w:tc><w:tcPr>${props.join("")}</w:tcPr>${body}</w:tc>`;
        c += span;
      }
      rows += `<w:tr>${r === 0 && table.firstChild?.firstChild?.type.name === "table_header" ? "<w:trPr><w:tblHeader/></w:trPr>" : ""}${cells}</w:tr>`;
    }
    return `<w:tbl><w:tblPr><w:tblStyle w:val="Grid"/><w:tblW w:w="0" w:type="auto"/><w:tblLook w:val="04A0"/></w:tblPr>${grid}${rows}</w:tbl>${this.paragraph("")}`;
  }
}

const styles = (lang: string) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Calibri" w:cs="Calibri"/><w:sz w:val="22"/><w:lang w:val="${escape(lang)}"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:spacing w:after="240"/></w:pPr><w:rPr><w:b/><w:sz w:val="48"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="TabTitle"><w:name w:val="Tab title"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="240" w:after="120"/><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="4" w:color="CFD1D6"/></w:pBdr></w:pPr><w:rPr><w:color w:val="50555C"/><w:sz w:val="20"/><w:caps/></w:rPr></w:style>
${[1, 2, 3, 4, 5, 6]
  .map(
    (n) =>
      `<w:style w:type="paragraph" w:styleId="Heading${n}"><w:name w:val="heading ${n}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="9"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="${n < 3 ? 360 : 240}" w:after="120"/><w:outlineLvl w:val="${n - 1}"/></w:pPr><w:rPr><w:b/><w:sz w:val="${[40, 32, 28, 24, 22, 22][n - 1]}"/></w:rPr></w:style>`,
  )
  .join("\n")}
<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:pPr><w:ind w:left="567"/><w:pBdr><w:left w:val="single" w:sz="18" w:space="8" w:color="CFD1D6"/></w:pBdr></w:pPr><w:rPr><w:color w:val="50555C"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Callout"><w:name w:val="Callout"/><w:basedOn w:val="Normal"/><w:pPr><w:shd w:val="clear" w:color="auto" w:fill="F6F7F8"/><w:ind w:left="170" w:right="170"/></w:pPr></w:style>
<w:style w:type="paragraph" w:styleId="CalloutLabel"><w:name w:val="Callout label"/><w:basedOn w:val="Callout"/><w:rPr><w:b/><w:sz w:val="18"/><w:color w:val="50555C"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="ToggleSummary"><w:name w:val="Toggle summary"/><w:basedOn w:val="Normal"/><w:rPr><w:b/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Pending"><w:name w:val="Placeholder"/><w:basedOn w:val="Normal"/><w:rPr><w:i/><w:color w:val="6B7178"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Caption"><w:name w:val="caption"/><w:basedOn w:val="Normal"/><w:pPr><w:jc w:val="center"/></w:pPr><w:rPr><w:sz w:val="18"/><w:color w:val="50555C"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Code"><w:name w:val="Code"/><w:basedOn w:val="Normal"/><w:pPr><w:shd w:val="clear" w:color="auto" w:fill="F6F7F8"/><w:spacing w:after="160" w:line="240" w:lineRule="auto"/></w:pPr><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/><w:sz w:val="19"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Formula"><w:name w:val="Formula"/><w:basedOn w:val="Code"/><w:pPr><w:jc w:val="center"/></w:pPr></w:style>
<w:style w:type="paragraph" w:styleId="Rule"><w:name w:val="Rule"/><w:basedOn w:val="Normal"/><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="CFD1D6"/></w:pBdr></w:pPr></w:style>
<w:style w:type="paragraph" w:styleId="CheckItem"><w:name w:val="Check item"/><w:basedOn w:val="Normal"/><w:pPr><w:ind w:left="360"/></w:pPr></w:style>
<w:style w:type="paragraph" w:styleId="ListContinue"><w:name w:val="List Continue"/><w:basedOn w:val="Normal"/><w:pPr><w:ind w:left="720"/></w:pPr></w:style>
${[1, 2, 3].map((n) => `<w:style w:type="paragraph" w:styleId="TOC${n}"><w:name w:val="toc ${n}"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="60"/><w:ind w:left="${(n - 1) * 360}"/></w:pPr></w:style>`).join("\n")}
<w:style w:type="character" w:styleId="CodeChar"><w:name w:val="Code char"/><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/><w:shd w:val="clear" w:color="auto" w:fill="F0F1F3"/></w:rPr></w:style>
<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:rPr><w:color w:val="1D4ED8"/><w:u w:val="single"/></w:rPr></w:style>
<w:style w:type="table" w:styleId="Grid"><w:name w:val="Table Grid"/><w:tblPr><w:tblBorders>${["top", "left", "bottom", "right", "insideH", "insideV"].map((side) => `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="CFD1D6"/>`).join("")}</w:tblBorders><w:tblCellMar><w:left w:w="108" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>
</w:styles>`;

const level = (ordered: boolean, ilvl: number, start = 1) =>
  `<w:lvl w:ilvl="${ilvl}"><w:start w:val="${start}"/><w:numFmt w:val="${ordered ? (["decimal", "lowerLetter", "lowerRoman"][ilvl % 3] ?? "decimal") : "bullet"}"/><w:lvlText w:val="${ordered ? `%${ilvl + 1}.` : (["•", "◦", "▪"][ilvl % 3] ?? "•")}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${720 + ilvl * 360}" w:hanging="360"/></w:pPr></w:lvl>`;

const abstract = (id: number, ordered: boolean) =>
  `<w:abstractNum w:abstractNumId="${id}"><w:multiLevelType w:val="hybridMultilevel"/>${Array.from({ length: 9 }, (_, ilvl) => level(ordered, ilvl)).join("")}</w:abstractNum>`;

function numberingXml(lists: readonly { id: number; ordered: boolean; start: number }[]): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${abstract(0, false)}${abstract(1, true)}${lists
    .map(
      (list) =>
        `<w:num w:numId="${list.id}"><w:abstractNumId w:val="${list.ordered ? 1 : 0}"/>${list.ordered ? `<w:lvlOverride w:ilvl="0"><w:startOverride w:val="${list.start}"/></w:lvlOverride>` : ""}</w:num>`,
    )
    .join("")}</w:numbering>`;
}

/** The document as a .docx file's bytes. */
export function toDocx(input: DocxInput): Uint8Array {
  const writer = new Writer(input);
  let body = writer.paragraph(`<w:r><w:t xml:space="preserve">${escape(input.title)}</w:t></w:r>`, {
    style: "Title",
  });
  const several = input.tabs.length > 1;
  input.tabs.forEach((tab, index) => {
    if (several) {
      const pageBreak = index > 0 && tab.parent === null ? '<w:r><w:br w:type="page"/></w:r>' : "";
      body += writer.paragraph(
        pageBreak + `<w:r><w:t xml:space="preserve">${escape(tab.title)}</w:t></w:r>`,
        { style: "TabTitle" },
      );
    }
    body += writer.blocks(tab.doc, contents(tab.doc));
  });
  const ns =
    'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"';
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document ${ns}><w:body>${body}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>`;
  const relationships = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>${writer.relationsXml()}</Relationships>`;
  const types = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="jpg" ContentType="image/jpeg"/><Default Extension="gif" ContentType="image/gif"/><Default Extension="svg" ContentType="image/svg+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`;
  const core = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${escape(input.title)}</dc:title><dc:language>${escape(input.lang)}</dc:language></cp:coreProperties>`;
  return zip([
    { name: "[Content_Types].xml", data: types },
    {
      name: "_rels/.rels",
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`,
    },
    { name: "docProps/core.xml", data: core },
    { name: "word/document.xml", data: document },
    { name: "word/styles.xml", data: styles(input.lang) },
    { name: "word/numbering.xml", data: numberingXml(writer.numbering) },
    { name: "word/_rels/document.xml.rels", data: relationships },
    ...writer.media,
  ]);
}
