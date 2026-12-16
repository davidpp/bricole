// CSV for chart sources and CSV blocks, as plain strings: no DOM, so the Worker, the tests and the
// page share it. RFC 4180 with the usual leniencies: LF or CRLF, a trailing newline, a byte-order
// mark, and an unterminated quote that runs to the end instead of failing.

export type Row = Record<string, string | number | boolean | null>;
export type ColumnType = "string" | "number" | "date" | "bool";
export const columnTypes: readonly ColumnType[] = ["string", "number", "date", "bool"];

/** The most data rows a chart source holds, inline or as a file. */
export const maxRows = 5000;

/** The most columns a CSV holds, for a chart or a CSV block. */
export const maxColumns = 100;
/** The most cells a CSV holds in all, so a wide file and a long one cost the same at most. */
export const maxCells = 250_000;

type Scan = { records: string[][]; over?: "columns" | "cells" };

/**
 * Records of a CSV text, at most `limit` of them and `maxCells` cells in all: the scan stops there,
 * so a huge file costs little. A cell past `width` in its record is dropped, not kept, and
 * `over` says which bound was met.
 */
function records(text: string, limit: number, width = maxColumns): Scan {
  const out: string[][] = [];
  let over: Scan["over"];
  let cells = 0;
  let record: string[] = [];
  let field = "";
  let quoted = false;
  let open = false;
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const push = () => {
    if (record.length < width) {
      record.push(field);
      cells++;
    } else over ??= "columns";
    field = "";
  };
  const end = () => {
    push();
    // A blank line is no record, and does not count against the limit.
    if (record.length === 1 && record[0] === "") cells--;
    else out.push(record);
    record = [];
    open = false;
  };
  while (i < text.length && out.length < limit) {
    if (cells >= maxCells) {
      over = "cells";
      break;
    }
    const char = text[i];
    if (char !== "\n" && char !== "\r") open = true;
    if (quoted) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        quoted = false;
      } else field += char;
      i++;
      continue;
    }
    if (char === '"' && field === "") quoted = true;
    else if (char === ",") push();
    else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[i + 1] === "\n") i++;
      end();
    } else field += char;
    i++;
  }
  // A last record without its newline still counts; a trailing newline adds none.
  if (out.length < limit && open && over !== "cells") end();
  return over === undefined ? { records: out } : { records: out, over };
}

/**
 * The records of a CSV text, the header included, at most `limit` of them (5,001 by default) and
 * `maxColumns` cells each: a wider record loses its last cells.
 */
export function parseCsv(text: string, limit = maxRows + 1): string[][] {
  return records(text, limit).records;
}

/**
 * How many cells the widest of a CSV text's first `limit` records holds, past `maxColumns` too:
 * records may be ragged. The scan reads at most `maxCells` cells, so a record it cut short counts
 * what it read.
 */
export function csvWidth(text: string, limit: number): number {
  const scan = records(text, limit, maxCells);
  const widest = scan.records.reduce((most, record) => Math.max(most, record.length), 0);
  return widest === 0 && scan.over === "cells" ? maxCells : widest;
}

const numberPattern = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;
/** A cell as a number, when it is one written plainly: Number() alone takes "", " " and 0x10. */
export const parseNumber = (cell: string): number | undefined => {
  const trimmed = cell.trim();
  if (!numberPattern.test(trimmed)) return undefined;
  const value = Number(trimmed);
  return Number.isFinite(value) ? value : undefined;
};

/**
 * Rows keyed by the header. Cells are typed by `columns`, or inferred: number when every non-empty
 * cell of the column parses, else string. An empty cell is null. A blank line is skipped.
 */
export function csvToRows(
  text: string,
  columns?: Record<string, ColumnType>,
): { rows: Row[] } | { problem: string } {
  // One more than the cap, so a file over it is told apart from one exactly at it.
  const scan = records(text, maxRows + 2);
  if (scan.over === "columns")
    return {
      problem: `The CSV file has a line of more than ${maxColumns} cells; keep the columns a chart needs.`,
    };
  if (scan.over === "cells")
    return { problem: `The CSV file holds more than ${maxCells} cells; aggregate it first.` };
  const all = scan.records.filter((record) => !(record.length === 1 && record[0] === ""));
  const header = all[0];
  if (header === undefined)
    return { problem: "The CSV file is empty; its first line names the columns." };
  const body = all.slice(1);
  if (body.length > maxRows)
    return { problem: `The CSV file holds more than ${maxRows} rows; aggregate it first.` };
  // A short row is padded out to the header's width, so the rows built hold this many cells.
  if (body.length * header.length > maxCells)
    return { problem: `The CSV file holds more than ${maxCells} cells; aggregate it first.` };
  const seen = new Set<string>();
  for (const [index, name] of header.entries()) {
    if (name === "")
      return { problem: `The CSV header's column ${index + 1} has no name; name every column.` };
    if (seen.has(name))
      return { problem: `The CSV header names column ${name} twice; name each column once.` };
    seen.add(name);
  }
  for (const name of Object.keys(columns ?? {}))
    if (!seen.has(name))
      return {
        problem: `columns names ${name}, which the CSV header does not have; its columns are ${header.join(", ")}.`,
      };
  for (const [index, record] of body.entries())
    if (record.slice(header.length).some((cell) => cell !== ""))
      return {
        problem: `CSV row ${index + 1} has ${record.length} cells, more than the header's ${header.length}.`,
      };

  const types = header.map((name, index): ColumnType => {
    const declared = columns?.[name];
    if (declared) return declared;
    const cells = body.map((record) => record[index] ?? "").filter((cell) => cell.trim() !== "");
    return cells.length > 0 && cells.every((cell) => parseNumber(cell) !== undefined)
      ? "number"
      : "string";
  });
  const rows: Row[] = [];
  for (const [rowIndex, record] of body.entries()) {
    const row: Row = {};
    for (const [index, name] of header.entries()) {
      const cell = record[index] ?? "";
      if (cell.trim() === "") {
        row[name] = null;
        continue;
      }
      switch (types[index]) {
        case "number": {
          const value = parseNumber(cell);
          if (value === undefined)
            return {
              problem: `CSV row ${rowIndex + 1}, column ${name}, holds ${cell.slice(0, 40)}, which is not a number.`,
            };
          row[name] = value;
          break;
        }
        case "bool": {
          const word = cell.trim().toLowerCase();
          if (word !== "true" && word !== "false")
            return {
              problem: `CSV row ${rowIndex + 1}, column ${name}, holds ${cell.slice(0, 40)}; a bool column holds true or false.`,
            };
          row[name] = word === "true";
          break;
        }
        default:
          row[name] = cell;
      }
    }
    rows.push(row);
  }
  return { rows };
}
