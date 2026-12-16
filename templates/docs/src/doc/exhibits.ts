// The code block's exhibit languages, as Claude Docs has them: a fence named latex (or math) is a
// display formula, csv a read-only grid over its text, markdown a rendered exhibit and prompt a
// stored request readers copy. The text stays the block's content, so editing, Markdown and the
// agent tools need nothing new; the page and the exports draw the exhibit from it.
import type { Node } from "prosemirror-model";
import { parseCsv } from "./csv";
import { schema } from "./schema";

export const exhibitLanguages = ["latex", "math", "csv", "markdown", "prompt"] as const;
export type Exhibit = "formula" | "csv" | "markdown" | "prompt";

/** What a code block shows instead of code, or undefined for plain code. */
export function exhibitOf(block: Node): Exhibit | undefined {
  if (block.type !== schema.nodes["code_block"]) return undefined;
  const language = block.attrs["language"];
  if (language === "latex" || language === "math") return "formula";
  if (language === "csv" || language === "markdown" || language === "prompt") return language;
  return undefined;
}

/** The most rows a CSV block draws; the rest stay in its text. */
export const maxGridRows = 500;

const cell = (type: "table_header" | "table_cell", value: string) =>
  schema.nodes[type]!.create(
    null,
    schema.nodes["paragraph"]!.create(null, value === "" ? null : schema.text(value)),
  );

/** A CSV block's text as a table node, its first record the header; undefined when empty. */
export function csvTable(text: string): Node | undefined {
  // Only what is drawn is read: the header and maxGridRows rows, each at most maxColumns wide.
  const records = parseCsv(text, maxGridRows + 1).filter(
    (record) => !(record.length === 1 && record[0] === ""),
  );
  if (records.length === 0) return undefined;
  const width = records.reduce((most, record) => Math.max(most, record.length), 0);
  const rows = records.map((record, index) =>
    schema.nodes["table_row"]!.create(
      null,
      Array.from({ length: width }, (_, c) =>
        cell(index === 0 ? "table_header" : "table_cell", record[c] ?? ""),
      ),
    ),
  );
  return schema.nodes["table"]!.create(null, rows);
}
