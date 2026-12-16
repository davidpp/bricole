import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  blockHash,
  blockJson,
  checkDoc,
  checkTree,
  currentVersion,
  type Document,
  orderTabs,
  readBlocks,
  readDocument,
  placeAt,
  sortKeyBetween,
} from "./document";
import { diffSequence, editSteps } from "./diff";
import { toHtml, toText } from "./export";
import { EditorState } from "prosemirror-state";
import { TableMap, tableEditing } from "prosemirror-tables";
import { AttrStep, Step, Transform } from "prosemirror-transform";
import {
  fromMarkdown,
  mergeMarkdown,
  rebaseMarkdown,
  sourceSteps,
  tableLines,
  toMarkdown,
} from "./markdown";
import { highlightColors, schema } from "./schema";

const fixture = (name: string) => readFileSync(join(import.meta.dir, "fixtures", name), "utf8");
/** A document written by the first release, frozen: every later release must read it. */
const v1: unknown = JSON.parse(fixture("v1.json"));
const everyBlock = fixture("every-block.md");

function readV1(): Document {
  const read = readDocument(structuredClone(v1));
  if (!read.ok) throw new Error(read.message);
  return read.value;
}
const plain = (id: string, value: string) => schema.node("paragraph", { id }, schema.text(value));
const centered = (id: string, value: string) =>
  schema.node("paragraph", { id, align: "center" }, schema.text(value));
const withoutIds = (doc: ReturnType<typeof fromMarkdown>) =>
  JSON.parse(JSON.stringify(doc.toJSON()).replace(/"id":"[^"]*"/g, '"id":null'));
const link = (href: string) => [
  {
    type: "paragraph",
    attrs: { id: "b1", align: null },
    content: [{ type: "text", text: "x", marks: [{ type: "link", attrs: { href } }] }],
  },
];
const bodyCell = (id: string, text: string, attrs: Record<string, unknown> = {}) =>
  schema.node("table_cell", attrs, [plain(id, text)]);
const headCell = (id: string, text: string, attrs: Record<string, unknown> = {}) =>
  schema.node("table_header", attrs, [plain(id, text)]);
const tab = (id: string, parent: string | null) => ({ id, title: id, sort: "i", parent });
const tabDoc = (doc: Document, index = 0) =>
  schema.nodeFromJSON({ type: "doc", content: doc.tabs[index]?.blocks });

describe("the versioned reader", () => {
  test("reads the frozen v1 document unchanged, as the current shape", () => {
    expect(readV1()).toEqual({ ...(v1 as Document), v: currentVersion });
  });

  test("refuses a shape newer than it knows, or none", () => {
    const newer = { ...(v1 as object), v: currentVersion + 1 };
    expect(readDocument(newer)).toMatchObject({
      ok: false,
      message: expect.stringContaining(`v${currentVersion + 1}`),
    });
    const { v: _, ...unnamed } = v1 as Record<string, unknown>;
    expect(readDocument(unnamed).ok).toBe(false);
  });

  test("refuses a block missing its id, an id used twice, and a bad attribute", () => {
    const doc = readV1();
    const blocks = structuredClone(doc.tabs[0]?.blocks ?? []);
    const first = blocks[0];
    if (first?.attrs === undefined) throw new Error("fixture");
    const without = structuredClone(blocks);
    if (without[0]?.attrs) without[0].attrs["id"] = null;
    expect(readBlocks(without, new Set())).toMatchObject({ ok: false });
    expect(readBlocks([first, first], new Set())).toMatchObject({
      ok: false,
      message: expect.stringContaining("twice"),
    });
    const tall = { ...first, attrs: { ...first.attrs, level: 9 } };
    expect(readBlocks([tall], new Set())).toMatchObject({ ok: false });
    const painted = structuredClone(blocks.find((block) => block.type === "table"));
    const cell = painted?.content?.[1]?.content?.[0];
    if (cell?.attrs === undefined) throw new Error("fixture");
    cell.attrs["background"] = "chartreuse";
    expect(readBlocks([painted], new Set())).toMatchObject({ ok: false });
  });

  test("refuses links that are not web, mail or in-document", () => {
    expect(readBlocks(link("https://example.com"), new Set()).ok).toBe(true);
    expect(readBlocks(link("#b1"), new Set()).ok).toBe(true);
    expect(readBlocks(link("javascript:alert(1)"), new Set()).ok).toBe(false);
    expect(readBlocks(link("data:text/html,x"), new Set()).ok).toBe(false);
  });

  test("checks the tab tree: one level of sub-tabs under a tab that exists", () => {
    expect(checkTree([tab("a", null), tab("b", "a")])).toBeUndefined();
    expect(checkTree([tab("a", null), tab("b", "x")])).toContain("not a tab");
    expect(checkTree([tab("a", null), tab("b", "a"), tab("c", "b")])).toContain("sub-tab");
  });
});

function highlightsIn(source: string): unknown[] {
  const found: unknown[] = [];
  fromMarkdown(source).descendants((node) => {
    for (const mark of node.marks)
      if (mark.type.name === "highlight") found.push(mark.attrs["color"]);
  });
  return found;
}

describe("Markdown", () => {
  test("every Markdown-held block comes back as the same Markdown", () => {
    const once = toMarkdown(fromMarkdown(everyBlock));
    expect(toMarkdown(fromMarkdown(once))).toBe(once);
    // The fixture is formatted by the repository's formatter, so compare what it means, not its spelling.
    expect(withoutIds(fromMarkdown(once))).toEqual(withoutIds(fromMarkdown(everyBlock)));
  });

  test("reads each S1 block and mark", () => {
    const doc = fromMarkdown(everyBlock);
    const types = new Set<string>();
    const marks = new Set<string>();
    doc.descendants((node) => {
      types.add(node.type.name);
      for (const mark of node.marks) marks.add(mark.type.name);
    });
    for (const type of [
      "heading",
      "paragraph",
      "bullet_list",
      "ordered_list",
      "list_item",
      "blockquote",
      "callout",
      "toggle",
      "toc",
      "horizontal_rule",
      "code_block",
      "table",
      "table_header",
      "hard_break",
    ])
      expect(types).toContain(type);
    for (const mark of [
      "strong",
      "em",
      "strike",
      "code",
      "link",
      "underline",
      "highlight",
      "color",
    ])
      expect(marks).toContain(mark);
    expect(readBlocks(blockJson(doc), new Set()).ok).toBe(true);
  });

  test("keeps text that looks like syntax as text", () => {
    const text = "1. not a list, # not a heading, *stars*, [brackets], <u>tags</u> and a | pipe";
    const doc = schema.node("doc", null, [
      schema.node("paragraph", { id: "b1" }, schema.text(text)),
    ]);
    expect(fromMarkdown(toMarkdown(doc)).textContent).toBe(text);
  });

  test("a highlight keeps its colour; yellow, the default, is written as a bare <mark>", () => {
    for (const color of highlightColors) {
      const source = `A <mark data-color="${color}">word</mark>.`;
      const written = toMarkdown(fromMarkdown(source));
      expect(written).toBe(color === "yellow" ? "A <mark>word</mark>.\n" : `${source}\n`);
      expect(highlightsIn(written)).toEqual([color]);
    }
  });

  test("an unchanged block keeps its node through Markdown source; a changed one keeps its id", () => {
    const doc = tabDoc(readV1());
    const source = toMarkdown(doc);
    expect(mergeMarkdown(doc, source).eq(doc)).toBe(true);
    const edited = mergeMarkdown(doc, source.replace("careful", "very careful"));
    const callout = (node: typeof doc) => {
      let found: typeof doc | undefined;
      node.forEach((block) => {
        if (block.type.name === "callout") found = block;
      });
      return found;
    };
    expect(callout(edited)?.attrs["id"]).toBe(callout(doc)?.attrs["id"]);
    expect(callout(edited)?.textContent).toContain("very careful");
    let table: typeof doc | undefined;
    edited.forEach((block) => {
      if (block.type.name === "table") table = block;
    });
    // The table did not change, so its width, colours and merged cell survive.
    expect(table?.attrs["width"]).toBe("full");
  });

  test("an edit inside a nested list keeps every id and check state around it", () => {
    const text = centered;
    const item = (id: string, checked: boolean | null, ...content: ReturnType<typeof text>[]) =>
      schema.node("list_item", { id, checked }, content);
    const doc = schema.node("doc", null, [
      schema.node("bullet_list", { id: "list" }, [
        item("i1", null, text("p1", "Seeds")),
        schema.node("list_item", { id: "i2", checked: null }, [
          text("p2", "Tools"),
          schema.node("bullet_list", { id: "inner" }, [
            item("i3", true, text("p3", "Gloves")),
            item("i4", false, text("p4", "Rake")),
          ]),
        ]),
      ]),
    ]);
    const source = toMarkdown(doc);
    const edited = mergeMarkdown(doc, source.replace("Rake", "Rake and hoe"));
    const ids: string[] = [];
    edited.descendants((node) => {
      ids.push(`${String(node.attrs["id"])}:${String(node.attrs["align"] ?? "")}`);
      return true;
    });
    expect(ids.filter((each) => !each.startsWith("undefined"))).toEqual([
      "list:",
      "i1:",
      "p1:center",
      "i2:",
      "p2:center",
      "inner:",
      "i3:",
      "p3:center",
      "i4:",
      "p4:center",
    ]);
    expect(edited.textContent).toContain("Rake and hoe");
    expect(edited.textContent).toContain("Gloves");
    // A new item between two takes a new id; the others keep theirs.
    const added = mergeMarkdown(doc, source.replace("- Seeds", "- Seeds\n- Twine"));
    const items: string[] = [];
    added.child(0).forEach((each) => items.push(String(each.attrs["id"])));
    expect(items[0]).toBe("i1");
    expect(items[1]).not.toMatch(/^i\d$/);
    expect(items[2]).toBe("i2");
  });

  test("an edit in a table keeps its id, cells, spans, colours and widths", () => {
    const doc = tabDoc(readV1());
    let table: typeof doc | undefined;
    doc.forEach((block) => {
      if (block.type.name === "table") table = block;
    });
    if (!table) throw new Error("fixture");
    const source = toMarkdown(doc);
    const cellText = table.child(1).child(0).textContent;
    const edited = mergeMarkdown(doc, source.replace(cellText, `${cellText} (moved)`));
    let after: typeof doc | undefined;
    edited.forEach((block) => {
      if (block.type.name === "table") after = block;
    });
    expect(after?.textContent).toContain("(moved)");
    // Everything Markdown cannot hold is as it was; only the text changed, and the second
    // column, 120 pixels in one cell of an older table, is 120 pixels in all of them.
    const strip = (node: typeof doc) =>
      JSON.stringify(node.toJSON())
        .replaceAll(/"text":"[^"]*"/g, "")
        .replaceAll(/"colwidth":[^,]*(,120\])?/g, "");
    if (!after) throw new Error("table");
    expect(strip(after)).toBe(strip(table));
    const widths: unknown[] = [];
    after.forEach((row) => widths.push(row.lastChild?.attrs["colwidth"]));
    expect(widths).toEqual([[120], [120], [120], [0, 120]]);
    expect(readBlocks(blockJson(edited), new Set(), [doc]).ok).toBe(true);
    // Text typed where the merged cell covers the grid splits it rather than vanish.
    const split = mergeMarkdown(doc, source.replace("| merged |  |", "| merged | extra |"));
    let regrown: typeof doc | undefined;
    split.forEach((block) => {
      if (block.type.name === "table") regrown = block;
    });
    expect(regrown?.textContent).toContain("extra");
    expect(regrown?.attrs).toEqual(table.attrs);
    // Split, it still passes the check a write makes.
    expect(readBlocks(blockJson(split), new Set(), [doc]).ok).toBe(true);
  });

  test("Markdown source rebases onto edits others made meanwhile", () => {
    const text = plain;
    const base = schema.node("doc", null, [text("a", "One"), text("b", "Two"), text("c", "Three")]);
    const source = toMarkdown(base);
    // Someone else changed b and added d while this page had the source open.
    const current = schema.node("doc", null, [
      text("a", "One"),
      text("b", "Two, by Sam"),
      text("d", "Four, by Sam"),
      text("c", "Three"),
    ]);
    // An untouched source changes nothing.
    expect(rebaseMarkdown(base, current, source).doc.eq(current)).toBe(true);
    const edited = rebaseMarkdown(base, current, source.replace("Three", "Three, by Robin")).doc;
    const blocks: string[] = [];
    edited.forEach((block) => blocks.push(`${String(block.attrs["id"])} ${block.textContent}`));
    expect(blocks).toEqual(["a One", "b Two, by Sam", "d Four, by Sam", "c Three, by Robin"]);
    // The source rewrote b, which Sam changed meanwhile: Sam's b stays, flagged, and the source's
    // text is a new block after the neighbour it follows in the source.
    const rewritten = rebaseMarkdown(base, current, "One\n\nNew\n\nThree\n");
    const texts: string[] = [];
    rewritten.doc.forEach((block) => texts.push(block.textContent));
    expect(texts).toEqual(["One", "New", "Two, by Sam", "Four, by Sam", "Three"]);
    expect(rewritten.conflicts).toEqual(["b"]);
    // A block removed in the source that nobody else touched goes, flagging nothing.
    const removed = rebaseMarkdown(base, current, "One\n\nTwo\n");
    const left: string[] = [];
    removed.doc.forEach((block) => left.push(block.textContent));
    expect(left).toEqual(["One", "Two, by Sam", "Four, by Sam"]);
    expect(removed.conflicts).toEqual([]);
  });

  test("two people's edits to different words of one paragraph both stay", () => {
    const base = schema.node("doc", null, [
      plain("a", "The quick brown fox jumps over the lazy dog."),
      plain("b", "Second."),
    ]);
    const start = toMarkdown(base);
    // Sam edits the middle of the paragraph by typing, while the source edits its start and end.
    const at = 1 + "The quick brown ".length;
    const current = new Transform(base).replaceWith(at, at + 3, schema.text("cat")).doc;
    const source = start.replace("quick", "slow").replace("lazy dog", "sleepy dog");
    const steps = sourceSteps(base, current, start, source);
    let after = current;
    for (const step of steps) after = step.apply(after).doc ?? after;
    expect(after.child(0).textContent).toBe("The slow brown cat jumps over the sleepy dog.");
    expect(after.child(0).attrs["id"]).toBe("a");
    expect(after.child(1).eq(base.child(1))).toBe(true);
    // Each step touches only the characters the source changed, never Sam's word between them.
    const sam = { from: at, to: at + 3 };
    for (const step of steps) {
      const json = step.toJSON() as { from: number; to: number };
      expect(json.to <= sam.from || json.from >= sam.to).toBe(true);
    }
  });

  test("blocks the source moved keep their new order and what others typed in them", () => {
    const base = schema.node("doc", null, [
      plain("a", "Alpha"),
      plain("b", "Beta"),
      plain("c", "Gamma"),
    ]);
    const start = toMarkdown(base);
    // Sam types into Beta; the source moves Gamma first.
    const current = new Transform(base).insert(1 + 5 + 2 + 4, schema.text(" by Sam")).doc;
    expect(current.child(1).textContent).toBe("Beta by Sam");
    const source = "Gamma\n\nAlpha\n\nBeta\n";
    let after = current;
    for (const step of sourceSteps(base, current, start, source))
      after = step.apply(after).doc ?? after;
    const blocks: string[] = [];
    after.forEach((block) => blocks.push(`${String(block.attrs["id"])} ${block.textContent}`));
    expect(blocks).toEqual(["c Gamma", "a Alpha", "b Beta by Sam"]);
  });

  test("a source change to a block's attributes keeps what others typed in it", () => {
    const base = schema.node("doc", null, [
      schema.node("heading", { id: "h", level: 2 }, schema.text("Spring plan")),
      schema.node("bullet_list", { id: "l" }, [
        schema.node("list_item", { id: "i", checked: false }, [plain("p", "Order seeds")]),
      ]),
    ]);
    const start = toMarkdown(base);
    // Sam types in the heading and in the task while the source changes the level and ticks it.
    const current = new Transform(base)
      .insert(1 + "Spring plan".length, schema.text(" (draft)"))
      .insert(
        base.child(0).nodeSize + 3 + "Order seeds".length + " (draft)".length,
        schema.text(" today"),
      ).doc;
    expect(current.textContent).toBe("Spring plan (draft)Order seeds today");
    const source = start.replace("## Spring", "### Spring").replace("[ ]", "[x]");
    const steps = sourceSteps(base, current, start, source);
    let after = current;
    for (const step of steps)
      after = Step.fromJSON(schema, step.toJSON()).apply(after).doc ?? after;
    expect(after.child(0).attrs).toMatchObject({ id: "h", level: 3 });
    expect(after.child(0).textContent).toBe("Spring plan (draft)");
    expect(after.child(1).child(0).attrs).toMatchObject({ id: "i", checked: true });
    expect(after.child(1).textContent).toBe("Order seeds today");
    // Attribute steps only, no replace over anyone's text.
    expect(steps.every((step) => step instanceof AttrStep)).toBe(true);
  });

  test("a block the source moves to the front and edits is a new block; others' typing stays", () => {
    const base = schema.node("doc", null, [
      plain("a", "Alpha first"),
      plain("b", "Beta second"),
      plain("c", "Gamma third paragraph"),
    ]);
    const start = toMarkdown(base);
    const current = new Transform(base).insert(1, schema.text("Sam: ")).doc;
    const source = "Gamma third paragraph, edited\n\nAlpha first\n\nBeta second\n";
    let after = current;
    for (const step of sourceSteps(base, current, start, source))
      after = step.apply(after).doc ?? after;
    const blocks: string[] = [];
    after.forEach((block) => blocks.push(`${String(block.attrs["id"])} ${block.textContent}`));
    // Moved past its neighbours, its id would not be checked by them: it comes back new.
    expect(blocks.slice(1)).toEqual(["a Sam: Alpha first", "b Beta second"]);
    expect(blocks[0]).toMatch(/^b\w+ Gamma third paragraph, edited$/);
  });

  test("typing in a table an older release stored leaves a table a write accepts", () => {
    const doc = tabDoc(readV1());
    let table: typeof doc | undefined;
    let at = 0;
    doc.forEach((block, offset) => {
      if (block.type.name === "table") {
        table = block;
        at = offset;
      }
    });
    if (!table) throw new Error("fixture");
    // The fixture's second column is 120 pixels in one cell only.
    expect(TableMap.get(table).problems?.[0]?.type).toBe("colwidth mismatch");
    const state = EditorState.create({ doc, plugins: [tableEditing()] });
    // Into the first body cell's paragraph: table, row, header cells, row, cell, paragraph.
    const inCell = at + 1 + table.child(0).nodeSize + 1 + 1 + 1;
    const typed = state.applyTransaction(state.tr.insertText("Green ", inCell)).state;
    expect(typed.doc.textContent).toContain("Green apples");
    expect(checkDoc(typed.doc, new Set(), [doc])).toBeUndefined();
  });

  test("an edited item shifted by an inserted one keeps its own id and attributes", () => {
    const doc = schema.node("doc", null, [
      schema.node("bullet_list", { id: "l1" }, [
        schema.node("list_item", { id: "i1", checked: null }, [centered("p1", "Seeds")]),
        schema.node("list_item", { id: "i2", checked: null }, [centered("p2", "Rake")]),
      ]),
    ]);
    const source = toMarkdown(doc).replace("- Rake", "- Twine\n- Rake and hoe");
    const edited = mergeMarkdown(doc, source);
    const items: string[] = [];
    edited
      .child(0)
      .forEach((item) =>
        items.push(
          `${String(item.attrs["id"])} ${String(item.child(0).attrs["id"])} ${String(item.child(0).attrs["align"])} ${item.textContent}`,
        ),
      );
    expect(items[0]).toBe("i1 p1 center Seeds");
    expect(items[1]).not.toMatch(/^i\d/);
    expect(items[2]).toBe("i2 p2 center Rake and hoe");
  });

  test("a long new item does not take a short old one's id for the letters they share", () => {
    const doc = schema.node("doc", null, [
      schema.node("bullet_list", { id: "l1" }, [
        schema.node("list_item", { id: "i1", checked: null }, [plain("p1", "Go")]),
        schema.node("list_item", { id: "i2", checked: null }, [plain("p2", "Rake")]),
      ]),
    ]);
    const edited = mergeMarkdown(doc, "- Good compost\n- Rake and hoe\n");
    const ids: string[] = [];
    edited.child(0).forEach((each) => ids.push(String(each.attrs["id"])));
    expect(ids[0]).not.toBe("i1");
    // Grown to three times its length, Rake is still itself.
    expect(ids[1]).toBe("i2");
  });

  test("a resized table keeps its surviving cells' colours, widths and paragraph ids", () => {
    const row = (...cells: ReturnType<typeof bodyCell>[]) => schema.node("table_row", null, cells);
    const table = schema.node("table", { id: "t1", width: "full" }, [
      row(headCell("h1", "Item", { colwidth: [160] }), headCell("h2", "Who")),
      row(bodyCell("c1", "Seeds", { colwidth: [160], background: "green" }), bodyCell("c2", "Sam")),
      row(
        bodyCell("c3", "Rake", { colwidth: [160] }),
        bodyCell("c4", "Robin", { background: "blue" }),
      ),
    ]);
    const doc = schema.node("doc", null, [table]);
    // A row in the middle and a column at the end; Robin's cell is edited too.
    const source = [
      "| Item | Who | When |",
      "| --- | --- | --- |",
      "| Seeds | Sam | May |",
      "| Twine | Ana | June |",
      "| Rake | Robin O. | July |",
      "",
    ].join("\n");
    const edited = mergeMarkdown(doc, source).child(0);
    expect(edited.attrs).toEqual(table.attrs);
    const grid = (node: typeof edited) => {
      const out: string[][] = [];
      node.forEach((r) => {
        const cells: string[] = [];
        r.forEach((c) =>
          cells.push(
            `${String(c.child(0).attrs["id"]).slice(0, 2)}|${String(c.attrs["background"])}|${JSON.stringify(c.attrs["colwidth"])}|${c.textContent}`,
          ),
        );
        out.push(cells);
      });
      return out;
    };
    const cells = grid(edited);
    expect(cells[0]?.slice(0, 2)).toEqual(["h1|null|[160]|Item", "h2|null|null|Who"]);
    expect(cells[1]?.slice(0, 2)).toEqual(["c1|green|[160]|Seeds", "c2|null|null|Sam"]);
    expect(cells[3]?.slice(0, 2)).toEqual(["c3|null|[160]|Rake", "c4|blue|null|Robin O."]);
    // The new row's first cell takes its column's width, so the table passes the write check.
    expect(cells[2]?.[0]).toMatch(/\|null\|\[160\]\|Twine$/);
    expect(readBlocks(blockJson(schema.node("doc", null, [edited])), new Set(), []).ok).toBe(true);
  });

  test("writes merged cells as one cell and empty neighbours", () => {
    const doc = tabDoc(readV1());
    let table: typeof doc | undefined;
    doc.forEach((block) => {
      if (block.type.name === "table") table = block;
    });
    if (!table) throw new Error("fixture");
    expect(tableLines(table).at(-1)).toBe("| merged |  |");
  });
});

/** The longest common subsequence's length, by the whole grid. */
function longest(a: readonly string[], b: readonly string[]): number {
  const grid = Array.from({ length: a.length + 1 }, () =>
    Array.from({ length: b.length + 1 }, () => 0),
  );
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      (grid[i] as number[])[j] =
        a[i] === b[j]
          ? ((grid[i + 1] as number[])[j + 1] as number) + 1
          : Math.max(
              (grid[i + 1] as number[])[j] as number,
              (grid[i] as number[])[j + 1] as number,
            );
  return (grid[0] as number[])[0] as number;
}

describe("diffSequence", () => {
  test("its hunks turn one sequence into the other with the fewest changes", () => {
    let seed = 7;
    const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    const word = () =>
      Array.from(
        { length: Math.floor(random() * 14) },
        () => "abc"[Math.floor(random() * 3)] as string,
      );
    for (let round = 0; round < 3000; round++) {
      const [a, b] = [word(), word()];
      const out: string[] = [];
      let at = 0;
      let changes = 0;
      for (const hunk of diffSequence(a, b, (x, y) => x === y)) {
        expect(hunk.from).toBeGreaterThanOrEqual(at);
        out.push(...a.slice(at, hunk.from), ...b.slice(hunk.at, hunk.end));
        changes += hunk.to - hunk.from + hunk.end - hunk.at;
        at = hunk.to;
      }
      out.push(...a.slice(at));
      expect(out).toEqual(b);
      expect(changes).toBe(a.length + b.length - 2 * longest(a, b));
    }
  });

  test("two edits far apart in a long paragraph are two small steps", () => {
    const long = Array.from(
      { length: 80 },
      (_, k) => `Row ${k} of the seed list, sorted by bed.`,
    ).join(" ");
    const before = schema.node("doc", null, [plain("a", long)]);
    const after = schema.node("doc", null, [
      plain(
        "a",
        long.replace("Row 1 of", "Row 1 (new) of").replace("Row 78 of", "Row 78 (new) of"),
      ),
    ]);
    const steps = editSteps(before, after);
    expect(steps).toHaveLength(2);
    for (const step of steps) {
      const json = step.toJSON() as { from: number; to: number };
      expect(json.to - json.from).toBeLessThan(10);
    }
  });
});

describe("exports", () => {
  test("HTML escapes text, keeps ids for in-document links, and names the language", () => {
    const doc = readV1();
    const html = toHtml(tabDoc(doc), "Plan <draft>", doc);
    expect(html).toContain('<html lang="fr-CA">');
    expect(html).toContain("<title>Plan &#60;draft&#62;</title>");
    expect(html).toContain('<a href="#b001">');
    expect(html).toContain('id="b001"');
    expect(html).toContain('<td colspan="2" data-color="blue">');
    // The width a column was resized to, and the table's own width.
    expect(html).toContain(`<colgroup><col><col style="width: 120px"></colgroup>`);
    expect(html).toContain('data-width="full"');
    expect(html).not.toContain("<script");
  });

  test("text keeps list markers and drops markup", () => {
    const text = toText(fromMarkdown("# Title\n\n- [x] done\n- [ ] open\n\n**bold**\n"));
    expect(text).toBe("Title\n\n[x] done\n[ ] open\n\nbold\n");
  });
});

const keyed = (id: string, sort: string) => ({ id, title: id, sort, parent: null });

describe("tabs", () => {
  test("sort keys fall strictly between their neighbours", () => {
    let keys = [sortKeyBetween(null, null)];
    for (let i = 0; i < 50; i++) {
      const at = i % (keys.length + 1);
      keys.splice(at, 0, sortKeyBetween(keys[at - 1] ?? null, keys[at] ?? null));
      expect(keys).toEqual(keys.toSorted());
      expect(new Set(keys).size).toBe(keys.length);
    }
    keys = ["h", "i"];
    expect(sortKeyBetween("h", "i") > "h").toBe(true);
    expect(sortKeyBetween("h", "i") < "i").toBe(true);
  });

  test("placing a tab between two that share a key moves the second past it", () => {
    // Two people added a tab at the end at once and picked the same key.
    const siblings = orderTabs([
      keyed("a", "i"),
      keyed("b", "r"),
      keyed("c", "r"),
      keyed("d", "v"),
    ]);
    const changed = placeAt(siblings, keyed("a", "i"), 1);
    const byId = new Map(changed.map((each) => [each.id, each]));
    const after = orderTabs(siblings.map((each) => byId.get(each.id) ?? each));
    expect(after.map((each) => each.id)).toEqual(["b", "a", "c", "d"]);
    expect(changed.map((each) => each.id)).toEqual(["a", "c"]);
    // A plain move changes the moved tab alone.
    expect(placeAt(after, keyed("d", "v"), 0).map((each) => each.id)).toEqual(["d"]);
  });

  test("reading order puts each sub-tab under its parent", () => {
    expect(orderTabs(readV1().tabs).map((each) => each.id)).toEqual([
      "tab-plan",
      "tab-notes",
      "tab-later",
    ]);
  });

  test("a block's hash changes with its content", () => {
    const [first, second] = readV1().tabs[0]?.blocks ?? [];
    if (!first || !second) throw new Error("fixture");
    expect(blockHash(first)).toBe(blockHash(structuredClone(first)));
    expect(blockHash(first)).not.toBe(blockHash(second));
  });
});
