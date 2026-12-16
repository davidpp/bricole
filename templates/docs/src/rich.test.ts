import { Database as Sqlite } from "bun:sqlite";
import { beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sqlite";
import type { Node } from "prosemirror-model";
import { exportTool } from "./agent/exporting";
import { uploadFile } from "./agent/files";
import {
  createDoc as createDocTool,
  editDoc as editDocTool,
  type ToolOutcome,
} from "./agent/store";
import { checkDoc, currentVersion, readDocument } from "./doc/document";
import { bodyHtml, toHtml, toText } from "./doc/export";
import { fromMarkdown, toMarkdown } from "./doc/markdown";
import { artifactRefRule, schema } from "./doc/schema";
import { unzip } from "./doc/zip";
import { exportDoc } from "./exporting";
import { chunkBytes, readFile, readLimited, receiveUpload, storeFile } from "./files";
import { csvToRows, csvWidth, maxCells, maxColumns, parseCsv } from "./doc/csv";
import { csvTable, maxGridRows } from "./doc/exhibits";
import { files as fileRows } from "./schema";
import { docOf } from "./log";
import { type Caller, type Database, readDoc } from "./store";

// S4's blocks end to end inside the app: each type through the schema and Markdown and back, through
// the exports, and written by an agent's edit_doc, on a real SQLite built from the migrations.
const root = join(import.meta.dir, "..");
const manifest: { migrations: string[] } = JSON.parse(
  readFileSync(join(root, "bricole.json"), "utf8"),
);

// Fictional actors in the act_ form.
const robin: Caller = {
  kind: "person",
  id: "act_robinokaforfictional2aaaa",
  can: (action) => ["data.read", "data.write", "artifact.publish"].includes(action),
};
const reader: Caller = {
  kind: "person",
  id: "act_readerfictional2aaaaaaaa",
  can: (a) => a === "data.read",
};

let db: Database;
beforeEach(() => {
  const sqlite = new Sqlite(":memory:");
  for (const path of manifest.migrations)
    for (const statement of readFileSync(join(root, path), "utf8").split(
      "--> statement-breakpoint",
    ))
      sqlite.run(statement);
  db = drizzle(sqlite);
});

const at = new Date("2026-12-04T12:00:00Z");
/** `n` hours after `at`. */
const hours = (n: number) => new Date(at.getTime() + n * 60 * 60 * 1000);

// Every write names itself; a call that sends opId (even as undefined) keeps what it sent.
let calls = 0;
const named = (args: Record<string, unknown>) =>
  "opId" in args ? args : { ...args, opId: `test-call-${++calls}` };
const createDoc: typeof createDocTool = (on, caller, args, now, me) =>
  createDocTool(on, caller, named(args), now, me);
const editDoc: typeof editDocTool = (on, caller, args, now, me) =>
  editDocTool(on, caller, named(args), now, me);
// oxlint-disable-next-line typescript/no-explicit-any -- tool answers are JSON the tests walk freely
type Value = Record<string, any>;
function ok(outcome: ToolOutcome): Value {
  if (!outcome.ok) throw new Error(`${outcome.refusal.code}: ${outcome.refusal.message}`);
  return outcome.value as Value;
}

/** A 2×1 PNG, red then blue. */
const png = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAEElEQVR4nGP4z8DAwMDAAAAQ/wH/Rt1D6QAAAABJRU5ErkJggg==",
  ),
  (char) => char.charCodeAt(0),
);
// A reference under the SDK's rule, to a fictional artifact.
const brief = "bricole://art_fictionalbriefpantrybrief2";
// A chip as an older release accepted it: it loads and shows, but never opens.
const olderBrief = "bricole://art_fictionalbrief01";
const csv = "week,signups\nW1,240\nW2,310\nW3,280\n";

const chart = (source: Value) => ({
  sources: { rows: source },
  definition: {
    source: "rows",
    title: "Weekly signups",
    axes: { x: [{ type: "band", column: "week" }], y: [{ title: "Signups" }] },
    marks: [{ type: "bar", y: "signups" }],
  },
});
const inlineRows = {
  kind: "data",
  data: [
    { week: "W1", signups: 240 },
    { week: "W2", signups: 310 },
  ],
};

function uploaded(args: Value): Value {
  return ok(uploadFile(db, robin, args, at));
}

/** A fresh doc whose only tab holds `markdown` with `blocks`, written by the agent tools. */
function docWith(markdown: string, blocks: Value = {}): { tab: string; doc: Node } {
  const made = ok(
    createDoc(db, robin, { title: "Rich blocks", markdown: "# Rich blocks\n", blocks: {} }, at),
  );
  const tab = String(made["tab"]["id"]);
  ok(
    editDoc(
      db,
      robin,
      {
        tab,
        ops: [
          {
            op: "insert",
            target: { kind: "root" },
            side: "end",
            source: { as: "markdown", content: markdown, blocks },
          },
        ],
      },
      at,
    ),
  );
  const read = readDoc(db, robin);
  if (!read.ok) throw new Error(read.message);
  const found = read.value.tabs.find((each) => each.id === tab);
  if (found === undefined) throw new Error(`no tab ${tab}`);
  return { tab, doc: docOf(found.blocks.map((block) => block.node)) };
}

const nodesOf = (doc: Node, name: string) => {
  const found: Node[] = [];
  doc.descendants((node) => {
    if (node.type.name === name) found.push(node);
  });
  return found;
};

describe("files", () => {
  test("an upload is stored in chunks, read back whole, and typed by its bytes", () => {
    const big = new Uint8Array(chunkBytes * 2 + 17).map((_, i) => i % 251);
    const stored = storeFile(db, robin, { name: "blob.bin", type: "image/png", bytes: big }, at);
    if (!stored.ok) throw new Error(stored.message);
    // Called a PNG, but its bytes are not one: never served as a picture.
    expect(stored.value.type).toBe("application/octet-stream");
    const read = readFile(db, reader, stored.value.file);
    if (!read.ok) throw new Error(read.message);
    expect(read.value.bytes).toEqual(big);
  });

  test("an agent uploads a picture in parts, with its provenance", () => {
    const first = uploaded({
      name: "dots.png",
      base64: btoa(String.fromCharCode(...png.subarray(0, 20))),
      more: true,
    });
    expect(first["complete"]).toBe(false);
    const done = uploaded({
      file: first["file"],
      offset: 20,
      base64: btoa(String.fromCharCode(...png.subarray(20))),
    });
    expect(done).toMatchObject({
      type: "image/png",
      width: 2,
      height: 1,
      complete: true,
      block: { type: "image" },
    });
    const csvFile = uploaded({
      name: "signups.csv",
      text: csv,
      origin: { tool: "query", connector: "warehouse" },
    });
    expect(csvFile).toMatchObject({
      type: "text/csv",
      origin: { tool: "query", connector: "warehouse" },
    });
  });

  test("a refused upload leaves no file behind", () => {
    const tooBig = storeFile(
      db,
      robin,
      { name: "huge.bin", bytes: new Uint8Array(10 * 1024 * 1024 + 1) },
      at,
    );
    expect(tooBig.ok ? undefined : tooBig.error).toBe("too-large");
    expect(storeFile(db, robin, { name: "empty.bin", bytes: new Uint8Array(0) }, at).ok).toBe(
      false,
    );
    expect(db.select().from(fileRows).all()).toHaveLength(0);
  });

  test("a reader cannot upload, and a block citing no file is refused", () => {
    expect(uploadFile(db, reader, { name: "x.txt", text: "x" }, at).ok).toBe(false);
    const made = ok(createDoc(db, robin, { title: "T", markdown: "# T\n", blocks: {} }, at));
    const tab = String(made["tab"]["id"]);
    const outcome = editDoc(
      db,
      robin,
      {
        tab,
        ops: [
          {
            op: "insert",
            target: { kind: "root" },
            side: "end",
            source: { as: "markdown", content: "![x](blob/fnosuchfile0000)" },
          },
        ],
      },
      at,
    );
    expect(outcome.ok).toBe(false);
  });
});

describe("each block type: Markdown round trip, export and the agent op", () => {
  test("image and attachment", () => {
    const picture = uploaded({ name: "dots.png", base64: btoa(String.fromCharCode(...png)) });
    const sheet = uploaded({ name: "budget.xlsx", base64: btoa("not really a spreadsheet") });
    const { doc } = docWith(
      `![Two dots](blob/${picture["file"]} "Red and blue")\n\n[budget.xlsx](blob/${sheet["file"]})`,
    );
    const [image] = nodesOf(doc, "image");
    const [attachment] = nodesOf(doc, "attachment");
    expect(image?.attrs).toMatchObject({
      file: picture["file"],
      alt: "Two dots",
      caption: "Red and blue",
    });
    expect(attachment?.attrs).toMatchObject({ file: sheet["file"], name: "budget.xlsx", size: 24 });
    const markdown = toMarkdown(doc);
    expect(toMarkdown(fromMarkdown(markdown))).toBe(markdown);
    expect(schema.nodeFromJSON(doc.toJSON()).eq(doc)).toBe(true);
    const html = exportDoc(db, robin, "html");
    if (!html.ok) throw new Error(html.message);
    expect(new TextDecoder().decode(html.value.bytes)).toContain("data:image/png;base64,");
  });

  test("chart from inline rows and from a CSV file, patched by path", () => {
    const file = uploaded({ name: "signups.csv", text: csv });
    const { tab, doc } = docWith("<?block a?>\n\n<?block b?>", {
      a: { type: "chart", ...chart(inlineRows) },
      b: { type: "chart", ...chart({ kind: "file", file: file["file"] }) },
    });
    const charts = nodesOf(doc, "chart");
    expect(charts).toHaveLength(2);
    const markdown = toMarkdown(doc);
    expect(markdown).toContain("```chart");
    expect(toMarkdown(fromMarkdown(markdown))).toBe(markdown);
    const html = exportDoc(db, robin, "html");
    if (!html.ok) throw new Error(html.message);
    expect((new TextDecoder().decode(html.value.bytes).match(/<svg/g) ?? []).length).toBe(2);

    const id = String(charts[0]!.attrs["id"]);
    ok(
      editDoc(
        db,
        robin,
        {
          tab,
          ops: [
            {
              op: "set",
              target: { kind: "blocks", ids: [id] },
              attrs: { patch: [{ path: "definition.title", value: "Signups by week" }] },
            },
          ],
        },
        at,
      ),
    );
    const read = readDoc(db, robin);
    if (!read.ok) throw new Error(read.message);
    const after = docOf(read.value.tabs.find((each) => each.id === tab)!.blocks.map((b) => b.node));
    expect((nodesOf(after, "chart")[0]!.attrs["definition"] as Value)["title"]).toBe(
      "Signups by week",
    );

    const bad = editDoc(
      db,
      robin,
      {
        tab,
        ops: [
          {
            op: "insert",
            target: { kind: "root" },
            side: "end",
            source: {
              as: "markdown",
              content: "<?block c?>",
              blocks: { c: { type: "chart", sources: inlineRows, definition: { colour: "red" } } },
            },
          },
        ],
      },
      at,
    );
    expect(bad.ok ? undefined : bad.refusal.code).toBe("chart_invalid");
  });

  test("diagram, formula, CSV, Markdown and prompt blocks", () => {
    const { doc } = docWith(
      [
        "```mermaid\nflowchart LR\n  A --> B\n```",
        "```latex\n\\int_0^1 x^2\\,dx = \\tfrac13\n```",
        "```csv\nname,count\nbeans,4\nrice,2\n```",
        "```markdown\n**Bold** claim\n```",
        "```prompt\nSummarise this page for the pantry team.\n```",
      ].join("\n\n"),
    );
    expect(nodesOf(doc, "diagram")).toHaveLength(1);
    const languages = nodesOf(doc, "code_block").map((block) => block.attrs["language"]);
    expect(languages).toEqual(["latex", "csv", "markdown", "prompt"]);
    const markdown = toMarkdown(doc);
    expect(toMarkdown(fromMarkdown(markdown))).toBe(markdown);
    const html = toHtml(doc, "Rich", {
      lang: "en",
      textFont: "funnel",
      headingFont: "funnel",
      wide: false,
    });
    expect(html).toContain('class="csv"');
    expect(html).toContain("<th><p>name</p>");
    expect(html).toContain("<strong>Bold</strong>");
    expect(html).toContain('class="formula"');
    expect(html).toContain('class="prompt"');
    expect(html).toContain("language-mermaid");
  });

  test("chips: mention, date, dropdown, tab and another artifact", () => {
    const tab = "plan";
    const { doc } = docWith(
      "Owner <?block who?> by <?block when?>, <?block state?>; see <?block plan?> and <?block brief?>.",
      {
        who: { type: "mention", person: "act_samlindqvistfictional2aaa", name: "Sam" },
        when: { type: "date", value: "2026-12-11" },
        state: { type: "dropdown", options: ["To do", "Doing", "Done"], index: 1 },
        plan: { type: "tab", tab },
        brief: { type: "artifact", ref: brief, title: "Pantry brief" },
      },
    );
    for (const name of ["mention", "date", "dropdown", "tab_link", "artifact_link"])
      expect(nodesOf(doc, name)).toHaveLength(1);
    expect(nodesOf(doc, "dropdown")[0]!.attrs["value"]).toBe("Doing");
    const markdown = toMarkdown(doc);
    expect(markdown).toContain("[@Sam](mention:act_samlindqvistfictional2aaa)");
    expect(markdown).toContain(`(${brief})`);
    expect(toMarkdown(fromMarkdown(markdown))).toBe(markdown);
    expect(toText(doc)).toContain("@Sam");
    expect(toText(doc)).toContain("Doing");
  });
});

// An artifact chip in a paragraph, and the stored document around it.
const chip = (ref: string) => ({
  type: "artifact_link",
  attrs: { ref, title: "Pantry brief" },
});
const paragraph = (id: string, words: string, ...chips: Value[]) => ({
  type: "paragraph",
  attrs: { id, align: null },
  content: [{ type: "text", text: words }, ...chips],
});
const tabOf = (...blocks: Value[]) => ({
  id: "plan",
  title: "Plan",
  sort: "i",
  parent: null,
  blocks,
});
const storedDoc = (...blocks: Value[]) => ({
  v: currentVersion,
  lang: "en",
  textFont: "sans",
  headingFont: "sans",
  wide: false,
  tabs: [tabOf(...blocks)],
});
const docOfBlocks = (...blocks: Value[]) => schema.nodeFromJSON({ type: "doc", content: blocks });

describe("a chip for another artifact", () => {
  test("an older document's looser id still loads, and its chip does not open", () => {
    const read = readDocument(storedDoc(paragraph("a1", "See ", chip(olderBrief))));
    expect(read.ok).toBe(true);
    const doc = docOfBlocks(paragraph("a1", "See ", chip(olderBrief)));
    const html = bodyHtml(doc, { artifactUrl: (ref) => `https://host.example.invalid/${ref}` });
    expect(html).not.toContain("<a");
    expect(html).toContain('<span class="chip">Pantry brief</span>');
    expect(toMarkdown(fromMarkdown(toMarkdown(doc)))).toBe(toMarkdown(doc));
  });

  test("a write keeps an older chip wherever it moves, and adds none", () => {
    const before = docOfBlocks(paragraph("a1", "See ", chip(olderBrief)), paragraph("a2", "Soil"));
    const edited = docOfBlocks(
      paragraph("a2", "Soil, then ", chip(olderBrief)),
      paragraph("a1", "See"),
    );
    expect(checkDoc(edited, new Set(), [before])).toBeUndefined();
    const added = docOfBlocks(paragraph("a2", "Soil and ", chip(olderBrief)));
    expect(checkDoc(added, new Set(), [docOfBlocks(paragraph("a2", "Soil"))])).toBe(
      artifactRefRule,
    );
    expect(checkDoc(docOfBlocks(paragraph("a2", "Soil and ", chip(brief))), new Set(), [])).toBe(
      undefined,
    );
  });

  test("a stored document holding an older id reads, and takes an agent's edit elsewhere", () => {
    const { tab } = docWith(`See [Pantry brief](${brief}).`);
    db.run(sql`update blocks set node = replace(node, ${brief}, ${olderBrief})`);
    const read = readDoc(db, robin);
    if (!read.ok) throw new Error(read.message);
    const held = read.value.tabs.find((each) => each.id === tab)!;
    expect(
      nodesOf(docOf(held.blocks.map((block) => block.node)), "artifact_link")[0]!.attrs,
    ).toEqual({
      ref: olderBrief,
      title: "Pantry brief",
    });
    ok(
      editDoc(
        db,
        robin,
        {
          tab,
          ops: [
            {
              op: "insert",
              target: { kind: "root" },
              side: "end",
              source: { as: "markdown", content: "Water on Thursdays." },
            },
          ],
        },
        at,
      ),
    );
  });

  test("a write never copies an older chip, though it may drop one", () => {
    const before = docOfBlocks(paragraph("a1", "See ", chip(olderBrief)), paragraph("a2", "Soil"));
    const copied = docOfBlocks(
      paragraph("a1", "See ", chip(olderBrief)),
      paragraph("a2", "Soil and ", chip(olderBrief)),
    );
    expect(checkDoc(copied, new Set(), [before])).toBe(artifactRefRule);
    const dropped = docOfBlocks(paragraph("a1", "See"), paragraph("a2", "Soil"));
    expect(checkDoc(dropped, new Set(), [before])).toBeUndefined();
  });

  test("an agent's edit cannot copy an older chip already in the tab", () => {
    const { tab } = docWith(`See [Pantry brief](${brief}).`);
    db.run(sql`update blocks set node = replace(node, ${brief}, ${olderBrief})`);
    const copy = editDoc(
      db,
      robin,
      {
        tab,
        ops: [
          {
            op: "insert",
            target: { kind: "root" },
            side: "end",
            source: { as: "markdown", content: `Again [Pantry brief](${olderBrief}).` },
          },
        ],
      },
      at,
    );
    expect(copy.ok).toBe(false);
  });

  test("an agent's edit adds a reference only under the SDK's rule", () => {
    const made = ok(
      createDoc(db, robin, { title: "Links", markdown: "# Links\n", blocks: {} }, at),
    );
    const tab = String(made["tab"]["id"]);
    const insert = (ref: string) =>
      editDoc(
        db,
        robin,
        {
          tab,
          ops: [
            {
              op: "insert",
              target: { kind: "root" },
              side: "end",
              source: { as: "markdown", content: `See [Pantry brief](${ref}).` },
            },
          ],
        },
        at,
      );
    const refused = insert(olderBrief);
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.refusal.message).toContain(artifactRefRule);
    expect(ok(insert(`${brief}/shelf.3`))).toBeDefined();
  });
});

describe("a share link's visitor", () => {
  test("exports name people without their act_ IDs, in every format", () => {
    docWith("Owner <?block who?>.", {
      who: { type: "mention", person: "act_samlindqvistfictional2aaa", name: "Sam" },
    });
    const visitor: Caller = { kind: "anonymous", can: (action) => action === "data.read" };
    for (const format of ["markdown", "html", "text", "docx"] as const) {
      const exported = exportDoc(db, visitor, format);
      if (!exported.ok) throw new Error(exported.message);
      const text =
        format === "docx"
          ? new TextDecoder().decode(unzip(exported.value.bytes).get("word/document.xml"))
          : new TextDecoder().decode(exported.value.bytes);
      expect(text).toContain("Sam");
      expect(text).not.toContain("act_sam");
    }
    const editor = exportDoc(db, robin, "markdown");
    if (!editor.ok) throw new Error(editor.message);
    expect(new TextDecoder().decode(editor.value.bytes)).toContain(
      "mention:act_samlindqvistfictional2aaa",
    );
  });
});

describe("older documents", () => {
  test("a v2 document, frozen, reads in this release as the current shape", () => {
    const read = readDocument(
      JSON.parse(readFileSync(join(import.meta.dir, "doc", "fixtures", "v2.json"), "utf8")),
    );
    if (!read.ok) throw new Error(read.message);
    expect(read.value.v).toBe(currentVersion);
    expect(read.value.tabs.length).toBeGreaterThan(0);
  });
});

describe("Word export", () => {
  test("every tab, with the picture and the chart as media, opens as a zip of WordprocessingML", () => {
    const picture = uploaded({ name: "dots.png", base64: btoa(String.fromCharCode(...png)) });
    docWith(`![Two dots](blob/${picture["file"]})\n\n<?block a?>\n\n\`\`\`csv\na,b\n1,2\n\`\`\``, {
      a: { type: "chart", ...chart(inlineRows) },
    });
    const answer = ok(exportTool(db, reader, { format: "docx" }));
    expect(answer["name"]).toEndWith(".docx");
    const bytes = Uint8Array.from(atob(answer["base64"]), (char) => char.charCodeAt(0));
    const files = unzip(bytes);
    for (const part of [
      "[Content_Types].xml",
      "word/document.xml",
      "word/styles.xml",
      "word/_rels/document.xml.rels",
    ])
      expect(files.has(part)).toBe(true);
    const media = [...files.keys()].filter((name) => name.startsWith("word/media/"));
    expect(media.some((name) => name.endsWith(".png"))).toBe(true);
    expect(media.some((name) => name.endsWith(".svg"))).toBe(true);
    const document = new TextDecoder().decode(files.get("word/document.xml"));
    expect(document).toContain("<w:drawing>");
    expect(document).toContain("<w:tbl>");
  });

  test("text formats export one tab, and an unknown format is refused", () => {
    docWith("Plain words.");
    expect(ok(exportTool(db, robin, { format: "markdown" }))["text"]).toContain("Plain words.");
    expect(exportTool(db, robin, { format: "pdf" }).ok).toBe(false);
  });
});

const b64 = (bytes: Uint8Array) => {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
};
/** A PNG header (2×1) padded to `size` bytes: typed by its bytes, as big as the test needs. */
const bigPng = (size: number) => {
  const out = new Uint8Array(size);
  out.set(png);
  return out;
};
const stored = (bytes: Uint8Array, name = "big.png") => {
  const outcome = storeFile(db, robin, { name, bytes }, at);
  if (!outcome.ok) throw new Error(outcome.message);
  return outcome.value.file;
};

const fileMetaOf = (file: unknown) =>
  db
    .select()
    .from(fileRows)
    .all()
    .find((row) => row.id === file);

const line = (cells: number, value = "1") => Array.from({ length: cells }, () => value).join(",");

const uploadRequest = (size: number) =>
  new Request("https://docs.example/api/files?name=x.bin", {
    method: "POST",
    body: new Uint8Array(size),
  });
describe("bounds on files, exports and CSV", () => {
  test("Word embeds a picture cited twice once", () => {
    const picture = uploaded({ name: "dots.png", base64: b64(png) });
    docWith(`![One](blob/${picture["file"]})\n\n![Two](blob/${picture["file"]})`);
    const exported = exportDoc(db, robin, "docx");
    if (!exported.ok) throw new Error(exported.message);
    const entries = unzip(exported.value.bytes);
    const media = [...entries.keys()].filter((name) => name.startsWith("word/media/"));
    expect(media).toHaveLength(1);
    const xml = new TextDecoder().decode(entries.get("word/document.xml"));
    const embeds = [...xml.matchAll(/r:embed="(rId\d+)"/g)].map((match) => match[1]);
    expect(embeds).toHaveLength(2);
    expect(new Set(embeds).size).toBe(1);
  });

  test("an export is refused from the stored sizes, before any picture is read", () => {
    const file = stored(bigPng(300 * 1024));
    docWith(`![A](blob/${file})\n\n![B](blob/${file})\n\n![C](blob/${file})`);
    // Word holds it once (300 KiB), under the 700 KiB an agent's answer carries.
    ok(exportTool(db, robin, { format: "docx" }));
    // HTML repeats it at every use, a third larger: 1.2 MiB.
    const html = exportTool(db, robin, { format: "html" });
    expect(html.ok ? undefined : html.refusal).toMatchObject({
      code: "too_large",
      data: { limit: 700 * 1024 },
    });
    expect(html.ok ? "" : html.refusal.message).toContain("Export as Markdown");
    ok(exportTool(db, robin, { format: "markdown" }));
    // Word holds every tab, so a tab it is given changes nothing.
    expect(exportDoc(db, robin, "docx", { tab: "nosuchtab" }).ok).toBe(true);
    // The sizes decide, not the bytes: a file recorded as 30 MiB is refused for the page too.
    db.update(fileRows)
      .set({ size: 30 * 1024 * 1024 })
      .run();
    const page = exportDoc(db, robin, "docx");
    expect(page.ok ? undefined : page.error).toBe("too-large");
  });

  test("a part names its offset; a retried part is a no-op and a wrong offset is refused", () => {
    const first = uploaded({ name: "dots.png", base64: b64(png.subarray(0, 30)), more: true });
    expect(first["next"]).toEqual({ file: first["file"], offset: 30 });
    const file = first["file"];
    const middle = { file, base64: b64(png.subarray(30, 50)), more: true };
    const noOffset = uploadFile(db, robin, middle, at);
    expect(noOffset.ok ? undefined : noOffset.refusal.code).toBe("bad_request");
    const ahead = uploadFile(db, robin, { ...middle, offset: 40 }, at);
    expect(ahead.ok ? "" : ahead.refusal.message).toContain("at offset 30, not 40");
    expect(uploaded({ ...middle, offset: 30 })["size"]).toBe(50);
    // The same part again, its answer lost: nothing changes.
    expect(uploaded({ ...middle, offset: 30 })).toMatchObject({ size: 50, complete: false });
    // Different bytes where that part went: refused.
    const other = uploadFile(
      db,
      robin,
      { file, base64: b64(png.subarray(0, 20)), more: true, offset: 30 },
      at,
    );
    expect(other.ok).toBe(false);
    const last = { file, base64: b64(png.subarray(50)), offset: 50 };
    expect(uploaded(last)).toMatchObject({ size: png.length, complete: true, type: "image/png" });
    expect(uploaded(last)).toMatchObject({ size: png.length, complete: true });
    const read = readFile(db, reader, file);
    if (!read.ok) throw new Error(read.message);
    expect(read.value.bytes).toEqual(png);
  });

  test("an upload's expiry counts from its last accepted part, not its first", () => {
    const first = uploaded({ name: "dots.png", base64: b64(png.subarray(0, 30)), more: true });
    const file = first["file"];
    // 20 hours in, a part arrives; 30 hours in, 10 hours after it, the upload is still there.
    const middle = { file, base64: b64(png.subarray(30, 50)), more: true, offset: 30 };
    expect(uploadFile(db, robin, middle, hours(20)).ok).toBe(true);
    const last = { file, base64: b64(png.subarray(50)), offset: 50 };
    const done = uploadFile(db, robin, last, hours(30));
    expect(done.ok ? done.value : undefined).toMatchObject({ size: png.length, complete: true });
    // One left a day past its last part is reclaimed.
    const idle = uploaded({ name: "idle.png", base64: b64(png.subarray(0, 30)), more: true });
    expect(uploadFile(db, robin, { ...middle, file: idle["file"] }, hours(20)).ok).toBe(true);
    const late = uploadFile(db, robin, { ...last, file: idle["file"] }, hours(45));
    expect(late.ok ? "" : late.refusal.message).toContain("No file");
  });

  test("a picture sent in small parts is still read as one: the prefix walks every chunk", () => {
    let file: unknown;
    let offset = 0;
    for (let start = 0; start < png.length; start += 8) {
      const part = png.subarray(start, start + 8);
      const answer = uploaded({
        ...(file === undefined ? { name: "dots.png" } : { file, offset }),
        base64: b64(part),
        ...(start + 8 < png.length ? { more: true } : {}),
      });
      file = answer["file"];
      offset = answer["size"];
    }
    expect(fileMetaOf(file)).toMatchObject({ type: "image/png", width: 2, height: 1 });
  });

  test("an image cites only a raster picture, and a file's new use is checked again", () => {
    const svg = uploaded({
      name: "logo.svg",
      type: "image/svg+xml",
      text: '<svg xmlns="http://www.w3.org/2000/svg"/>',
    });
    expect(svg["type"]).toBe("image/svg+xml");
    expect(svg["block"]).toEqual({ type: "attachment", file: svg["file"] });
    const { tab, doc } = docWith(`[logo.svg](blob/${svg["file"]})`);
    const [attachment] = nodesOf(doc, "attachment");
    const read = readDoc(db, robin);
    if (!read.ok) throw new Error(read.message);
    const outcome = editDoc(
      db,
      robin,
      {
        tab,
        ops: [
          {
            op: "replace",
            target: { kind: "blocks", ids: [String(attachment!.attrs["id"])] },
            with: { as: "markdown", content: `![logo](blob/${svg["file"]})` },
            ifRev: read.value.rev,
          },
        ],
      },
      at,
    );
    expect(outcome.ok ? undefined : outcome.refusal.code).toBe("file_none");
  });

  test("an upload left unfinished for a day is reclaimed; complete files stay", () => {
    const done = uploaded({ name: "dots.png", base64: b64(png) });
    const open = uploaded({ name: "half.png", base64: b64(png.subarray(0, 10)), more: true });
    const later = new Date(at.getTime() + 25 * 60 * 60 * 1000);
    ok(uploadFile(db, robin, { name: "new.txt", text: "x" }, later));
    const ids = db
      .select()
      .from(fileRows)
      .all()
      .map((row) => row.id);
    expect(ids).toContain(done["file"]);
    expect(ids).not.toContain(open["file"]);
    const gone = uploadFile(
      db,
      robin,
      { file: open["file"], offset: 10, base64: b64(png.subarray(10)) },
      later,
    );
    expect(gone.ok).toBe(false);
  });

  test("an upload's grant is checked before its body is read, and its size while reading", async () => {
    const refused = uploadRequest(10);
    expect(await receiveUpload(reader, refused)).toMatchObject({ ok: false, error: "forbidden" });
    expect(refused.bodyUsed).toBe(false);
    expect(await receiveUpload(robin, uploadRequest(10 * 1024 * 1024 + 1))).toMatchObject({
      ok: false,
      error: "too-large",
    });
    expect(await receiveUpload(robin, uploadRequest(10))).toMatchObject({ ok: true });
  });

  test("an upload body is read no further than the limit", async () => {
    let pulls = 0;
    let cancelled = false;
    const stream = (chunks: number, size: number) =>
      new ReadableStream<Uint8Array>({
        pull(controller) {
          if (pulls++ < chunks) controller.enqueue(new Uint8Array(size).fill(7));
          else controller.close();
        },
        cancel() {
          cancelled = true;
        },
      });
    expect(await readLimited(stream(1000, 1024 * 1024), 3 * 1024 * 1024)).toBeUndefined();
    expect(cancelled).toBe(true);
    expect(pulls).toBeLessThanOrEqual(5);
    pulls = 0;
    expect((await readLimited(stream(2, 10), 100))?.length).toBe(20);
  });
});

describe("CSV bounds", () => {
  test("a CSV wider than the column cap is refused for a chart and cut for a grid", () => {
    const wide = `${line(maxColumns + 1, "c").replace(/c/g, (_, i: number) => `c${i}`)}\n${line(maxColumns + 1)}\n`;
    const parsed = csvToRows(wide);
    expect("problem" in parsed ? parsed.problem : "").toContain(`more than ${maxColumns} cells`);
    expect(parseCsv(`${line(5000)}\n`)[0]).toHaveLength(maxColumns);
    const table = csvTable(`${line(5000)}\n${line(5000)}\n`);
    expect(table?.firstChild?.childCount).toBe(maxColumns);
    expect(csvWidth(`${line(5000)}\n${line(3)}\n`, maxGridRows + 1)).toBe(5000);
    expect(csvWidth('a,"b,c"\n1,2\n', maxGridRows + 1)).toBe(2);
    // Ragged: a row wider than the header counts, and one past the rows drawn does not.
    const ragged = `${line(3)}\n${line(2)}\n${line(150)}\n${line(4)}\n`;
    expect(csvWidth(ragged, maxGridRows + 1)).toBe(150);
    expect(csvWidth(ragged, 2)).toBe(3);
  });

  test("a CSV with more cells than the cap is refused before its rows are built", () => {
    const header = Array.from({ length: 60 }, (_, i) => `c${i}`).join(",");
    const text = `${header}\n${Array.from({ length: Math.ceil(maxCells / 60) + 1 }, () => line(60)).join("\n")}\n`;
    const parsed = csvToRows(text);
    expect("problem" in parsed ? parsed.problem : "").toContain(`more than ${maxCells} cells`);
  });

  test("short rows count at the header's width, since they are padded out to it", () => {
    // 100 columns over 5,000 one-cell rows: 5,100 cells written, 500,000 once padded.
    const header = Array.from({ length: maxColumns }, (_, i) => `c${i}`).join(",");
    const text = `${header}
${Array.from({ length: 5000 }, (_, i) => `${i}`).join("\n")}\n`;
    const parsed = csvToRows(text);
    expect("problem" in parsed ? parsed.problem : "").toContain(`more than ${maxCells} cells`);
    // At the cap exactly, the same short rows are taken.
    const fits = `${header}\n${Array.from({ length: maxCells / maxColumns }, (_, i) => `${i}`).join("\n")}\n`;
    const rows = csvToRows(fits);
    expect("rows" in rows ? rows.rows.length : 0).toBe(maxCells / maxColumns);
  });
});
