// The whole document as one file, for the page's Export menu (GET api/export) and the export_doc
// tool: every tab in order, pictures read from this document's files. The Worker has no DOM, so a
// Mermaid diagram is written as its source; a chart is drawn by app code as SVG.
import { settled } from "./doc/suggest";
import type { Node } from "prosemirror-model";
import { chartSvg, toHtml, toText } from "./doc/export";
import { type NodeJson, orderTabs } from "./doc/document";
import { type Picture, toDocx } from "./doc/docx";
import { exhibitOf } from "./doc/exhibits";
import { fromMarkdown, toMarkdown } from "./doc/markdown";
import { inArray } from "drizzle-orm";
import { fileMeta, fileText, readFile } from "./files";
import { pictureTypes } from "./pictures";
import { docOf } from "./log";
import { type Database, files } from "./schema";
import { type Caller, type Outcome, readDoc } from "./store";

export const exportFormats = ["docx", "markdown", "html", "text"] as const;
export type ExportFormat = (typeof exportFormats)[number];

export type Exported = { name: string; type: string; bytes: Uint8Array };

/**
 * The most file bytes one export reads: its pictures, counted as they are embedded, and the CSV
 * files its charts draw from. A Worker has 128 MB, and a Word file holds its pictures twice while
 * it is packed (the parts, then the ZIP), an HTML file a third larger as base64 and again as text.
 */
export const maxExportFileBytes = 24 * 1024 * 1024;

const wordTypes: Record<string, Picture["type"]> = {
  "image/png": "png",
  "image/jpeg": "jpeg",
  "image/gif": "gif",
};

export function base64(bytes: Uint8Array): string {
  let binary = "";
  for (let at = 0; at < bytes.length; at += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(binary);
}

/**
 * A block as a share link's visitor may have it: a mention keeps its name and drops the act_ ID,
 * as every JSON answer does (forVisitor in src/server/index.ts); a file is not JSON.
 */
function withoutPeople(node: NodeJson): NodeJson {
  const content = node.content?.map(withoutPeople);
  const attrs = node.type === "mention" ? { ...node.attrs, person: null } : node.attrs;
  return {
    ...node,
    ...(attrs === undefined ? {} : { attrs }),
    ...(content === undefined ? {} : { content }),
  };
}

const isPicture = (type: string) => (pictureTypes as readonly string[]).includes(type);

const mebibytes = (bytes: number) =>
  bytes < 1024 * 1024
    ? `${Math.ceil(bytes / 1024)} KiB`
    : `${(bytes / 1024 / 1024).toFixed(1)} MiB`;

/**
 * What exporting `docs` as `format` costs in file bytes, from the stored sizes: `embedded`, the
 * pictures the file will hold (Word holds each once; HTML repeats its data: URL at every use, a
 * third larger as base64), and `read`, the memory those take while the file is built (twice for
 * HTML) plus the CSV files the charts draw from. Charts are drawn from rows a CSV caps, so their
 * SVG is not counted.
 */
function fileCost(
  db: Database,
  format: "docx" | "html",
  docs: readonly Node[],
): { embedded: number; read: number } {
  const images = new Map<string, number>();
  const sources = new Set<string>();
  const walk = (doc: Node) =>
    doc.descendants((node) => {
      // A Markdown exhibit is drawn from its text, pictures included.
      if (exhibitOf(node) === "markdown") walk(fromMarkdown(node.textContent));
      if (node.type.name === "image") {
        const file = String(node.attrs["file"]);
        images.set(file, (images.get(file) ?? 0) + 1);
      }
      if (node.type.name === "chart")
        for (const source of Object.values(
          (node.attrs["sources"] ?? {}) as Record<string, { kind?: unknown; file?: unknown }>,
        ))
          if (source?.kind === "file" && typeof source.file === "string") sources.add(source.file);
      return true;
    });
  docs.forEach(walk);
  const ids = [...new Set([...images.keys(), ...sources])];
  const rows =
    ids.length === 0
      ? []
      : db
          .select({ id: files.id, size: files.size, type: files.type, complete: files.complete })
          .from(files)
          .where(inArray(files.id, ids))
          .all();
  let embedded = 0;
  let read = 0;
  for (const row of rows) {
    if (!row.complete) continue;
    const uses = images.get(row.id) ?? 0;
    if (uses > 0 && (format === "docx" ? row.type in wordTypes : isPicture(row.type))) {
      const cost = format === "docx" ? row.size : Math.ceil(row.size / 3) * 4 * uses;
      embedded += cost;
      // HTML builds its page as a string first, which may take two bytes a character.
      read += format === "docx" ? cost : cost * 2;
    }
    if (sources.has(row.id)) read += row.size;
  }
  return { embedded, read };
}

/** A file name from a title: what a person would type, without the characters a disk refuses. */
const fileName = (title: string) =>
  Array.from(title, (char) =>
    char.charCodeAt(0) < 0x20 || '\\/:*?"<>|'.includes(char) ? " " : char,
  )
    .join("")
    .replace(/ +/g, " ")
    .trim()
    .slice(0, 120) || "Document";

const encode = (text: string) => new TextEncoder().encode(text);

/**
 * The document in `format`. Word gets every tab; the text formats get one tab, `tab` or the first,
 * as the page's own exports do.
 */
export function exportDoc(
  db: Database,
  caller: Caller,
  format: ExportFormat,
  options: {
    title?: string;
    tab?: string;
    /** The most picture bytes the file may embed, below the export's own limit. */
    maxPictureBytes?: number;
  } = {},
): Outcome<Exported> {
  const read = readDoc(db, caller);
  if (!read.ok) return read;
  const visitor = caller.kind === "anonymous";
  const tabs = orderTabs(read.value.tabs).map((tab) => ({
    ...tab,
    // A file holds the tab as it stands before its open suggestions.
    doc: settled(
      docOf(tab.blocks.map((block) => (visitor ? withoutPeople(block.node) : block.node))),
    ),
  }));
  const first = tabs[0];
  if (first === undefined)
    return { ok: false, error: "invalid-request", message: "The document has no tab." };
  const title = options.title?.trim() || first.title;
  const tab = options.tab === undefined ? first : tabs.find((each) => each.id === options.tab);
  // Word holds every tab, so it never names one.
  if (tab === undefined && format !== "docx")
    return { ok: false, error: "invalid-request", message: `No tab ${options.tab}.` };
  // What the file will hold is known from the stored sizes, before a single byte is read.
  if (format === "docx" || format === "html") {
    const cost = fileCost(
      db,
      format,
      format === "docx" ? tabs.map((each) => each.doc) : [(tab ?? first).doc],
    );
    const limit = Math.min(maxExportFileBytes, options.maxPictureBytes ?? Infinity);
    if (cost.read > maxExportFileBytes || cost.embedded > limit)
      return {
        ok: false,
        error: "too-large",
        message: `The pictures and chart data in this document come to ${mebibytes(cost.embedded > limit ? cost.embedded : cost.read)} in ${format === "docx" ? "Word" : "HTML"}, over the ${mebibytes(cost.embedded > limit ? limit : maxExportFileBytes)} an export holds. Export as Markdown or text, which link pictures instead of embedding them.`,
      };
  }
  // Each file is read once per export, however many blocks cite it, and only one the budget
  // counted: its description is checked before its bytes are read.
  const embeddable = (file: unknown, accept: (type: string) => boolean) => {
    const meta = fileMeta(db, caller, file);
    if (!meta.ok || !accept(meta.value.type) || meta.value.width === null) return undefined;
    const found = readFile(db, caller, file);
    return found.ok ? found.value : undefined;
  };
  const texts = new Map<string, string | undefined>();
  const urls = new Map<string, string | undefined>();
  const assets = {
    fileText: (file: string) => {
      if (!texts.has(file)) texts.set(file, fileText(db, file));
      return texts.get(file);
    },
    // A standalone file holds its pictures as data: URLs.
    fileUrl: (file: string) => {
      if (urls.has(file)) return urls.get(file);
      const found = embeddable(file, isPicture);
      const url =
        found === undefined ? undefined : `data:${found.meta.type};base64,${base64(found.bytes)}`;
      urls.set(file, url);
      return url;
    },
  };

  if (format === "docx") {
    const images = new Map<string, Picture | undefined>();
    const picture = (block: Node): Picture | undefined => {
      if (block.type.name === "image") {
        const key = String(block.attrs["file"]);
        if (!images.has(key)) {
          const file = embeddable(key, (type) => type in wordTypes);
          images.set(
            key,
            file === undefined
              ? undefined
              : {
                  bytes: file.bytes,
                  type: wordTypes[file.meta.type]!,
                  width: file.meta.width ?? 1,
                  height: file.meta.height ?? 1,
                  key,
                },
          );
        }
        return images.get(key);
      }
      if (block.type.name === "chart") {
        const drawn = chartSvg(block, assets, "print");
        if (!("svg" in drawn)) return undefined;
        const size = /viewBox="0 0 ([\d.]+) ([\d.]+)"/.exec(drawn.svg);
        return {
          bytes: new TextEncoder().encode(drawn.svg),
          type: "svg",
          width: Number(size?.[1] ?? 640),
          height: Number(size?.[2] ?? 360),
        };
      }
      return undefined;
    };
    const bytes = toDocx({
      title,
      lang: read.value.lang,
      tabs: tabs.map((each) => ({ title: each.title, parent: each.parent, doc: each.doc })),
      picture,
    });
    return {
      ok: true,
      value: {
        name: `${fileName(title)}.docx`,
        type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        bytes,
      },
    };
  }

  if (tab === undefined)
    return { ok: false, error: "invalid-request", message: `No tab ${options.tab}.` };
  const name = fileName(tab === first && options.title ? title : tab.title);
  switch (format) {
    case "markdown":
      return {
        ok: true,
        value: {
          name: `${name}.md`,
          type: "text/markdown; charset=utf-8",
          bytes: encode(toMarkdown(tab.doc)),
        },
      };
    case "html":
      return {
        ok: true,
        value: {
          name: `${name}.html`,
          type: "text/html; charset=utf-8",
          bytes: encode(toHtml(tab.doc, tab.title, read.value, assets)),
        },
      };
    case "text":
      return {
        ok: true,
        value: {
          name: `${name}.txt`,
          type: "text/plain; charset=utf-8",
          bytes: encode(toText(tab.doc)),
        },
      };
  }
}
