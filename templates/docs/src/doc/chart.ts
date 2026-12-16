// The chart block: a closed declarative definition, checked here and drawn here as SVG from its
// rows, so no code an author or agent wrote ever runs. Plain strings and data, no DOM: the Worker,
// the tests and the page share it. The grammar keeps Claude Docs' names (a definition names
// columns and never computes) so its guide text transfers; v1 leaves out tiles, stat tiles,
// sparkline tables, a second y axis and small multiples.
import { type ColumnType, type Row, columnTypes, csvToRows, maxRows } from "./csv";
import { idPattern } from "./schema";

export type ChartSource =
  | { kind: "data"; data: Row[] }
  | { kind: "file"; file: string; columns?: Record<string, ColumnType> };
export type ChartSources = Record<string, ChartSource>;

export type Period = "day" | "week" | "month" | "quarter" | "year";
/** d3-format's spec subset: `[+][,][.precision][~](d|f|s|%)`, with affixes for units such as `$`. */
export type NumberFormat = { kind: "number"; spec?: string; prefix?: string; suffix?: string };
/** strftime, for a time axis's ticks. */
export type TimeFormat = { kind: "time"; spec: string };
export type XAxis =
  | { type: "time"; column: string; period?: Period; title?: string; format?: TimeFormat }
  | { type: "band"; column: string; title?: string }
  | { type: "linear" | "log"; column: string; title?: string; format?: NumberFormat };
export type YAxis = {
  type?: "linear" | "log";
  title?: string;
  format?: NumberFormat;
  min?: number;
  max?: number;
};
/** Long rows: a column says which series a row belongs to. */
export type Split = { by: string; title?: string };
export type Mark = {
  type: "bar" | "line" | "area" | "point";
  y: string;
  group?: Split;
  stack?: Split;
  labels?: boolean;
  format?: NumberFormat;
  title?: string;
};
export type Label =
  | { kind: "text"; text: string }
  | { kind: "column"; column: string; format?: NumberFormat };
/** A rule or a span per row of its source: a level is a one-row source, never a typed literal. */
export type Annotation =
  | { kind: "rule"; axis: "x" | "y"; value: string; source?: string; labels?: Label[] }
  | { kind: "span"; axis: "x" | "y"; range: [string, string]; source?: string; labels?: Label[] };
export type ChartDefinition = {
  source: string;
  title?: string;
  note?: string;
  axes: { x: [XAxis]; y?: [YAxis] };
  marks: Mark[];
  annotations?: Annotation[];
};

const maxTitle = 60;
const maxNote = 300;
const maxMarks = 8;
const maxAnnotations = 8;
const maxSources = 8;
const maxSeries = 6;
const maxSlots = 500;
const maxPatches = 32;
const periods: readonly Period[] = ["day", "week", "month", "quarter", "year"];
const markTypes = ["bar", "line", "area", "point"] as const;

const definitionKeys = ["source", "title", "note", "axes", "marks", "annotations"];
const markKeys = ["type", "y", "group", "stack", "labels", "format", "title"];
const splitKeys = ["by", "title"];
const yKeys = ["type", "title", "format", "min", "max"];
const xKeys: Record<string, string[]> = {
  time: ["type", "column", "period", "title", "format"],
  band: ["type", "column", "title"],
  linear: ["type", "column", "title", "format"],
  log: ["type", "column", "title", "format"],
};
const annotationKeys: Record<string, string[]> = {
  rule: ["kind", "axis", "value", "source", "labels"],
  span: ["kind", "axis", "range", "source", "labels"],
};
const labelKeys: Record<string, string[]> = {
  text: ["kind", "text"],
  column: ["kind", "column", "format"],
};
const formatKeys: Record<string, string[]> = {
  number: ["kind", "spec", "prefix", "suffix"],
  time: ["kind", "spec"],
};

/** The road for a name another grammar uses, or one this version leaves out, per kind of object. */
type Hints = Record<string, string>;
const multiples = "small multiples are not in v1, so draw one chart per value";
const grammar = "axes name columns, and marks name their y column";
const definitionHints: Hints = {
  columns: multiples,
  wrap: multiples,
  orient: "horizontal bars are not in v1",
  kind: "the block is the chart, so the definition holds only what draws it",
  v: "the block is the chart, so the definition holds only what draws it",
  scales: grammar,
  encoding: grammar,
  channels: grammar,
};
const axisHints: Hints = {
  side: "a second axis is not in v1",
  domain: "pin the y axis with min and max",
  zero: "bars and areas start at zero on their own; pin the y axis with min and max",
  sort: "rows draw in their order, so sort them in the source",
  order: "rows draw in their order, so sort them in the source",
};
const markHints: Hints = {
  color: "colour follows the series, so split the mark with group",
  colour: "colour follows the series, so split the mark with group",
  kind: 'a mark says what it is with type, such as {"type": "bar"}',
  axis: "a second y axis is not in v1, so draw the other measure as its own chart",
  whisker: "whiskers are not in v1",
  dash: "dashed series are not in v1, so split the line with group",
  hatch: "hatched bars are not in v1, so split the bars with group",
  size: "bubbles are not in v1",
  tone: "tones are not in v1",
  shade: "tiles are not in v1",
  source: "a mark draws from definition.source in v1",
  x: "the x column is axes.x[0].column",
};
const annotationHints: Hints = {
  x: "a rule names its column with value, a span its two with range",
  y: "a rule names its column with value, a span its two with range",
  dash: "a rule is always dashed",
  color: "annotations take the chart's quiet ink",
  colour: "annotations take the chart's quiet ink",
};

type Plain = Record<string, unknown>;
const isPlain = (value: unknown): value is Plain =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const show = (value: unknown): string => {
  const text = typeof value === "string" ? value : (JSON.stringify(value) ?? String(value));
  return text.length > 40 ? `${text.slice(0, 40)}…` : text;
};

// ---------------------------------------------------------------------------------------------
// Checking

/** An object whose keys are all in `keys`, or the message that names the one that is not. */
function closed(
  value: unknown,
  path: string,
  keys: readonly string[],
  what: string,
  hints: Hints = {},
): string | undefined {
  if (!isPlain(value)) return `${path} is ${what}.`;
  for (const key of Object.keys(value)) {
    if (keys.includes(key)) continue;
    const hint = Object.hasOwn(hints, key) ? hints[key] : undefined;
    return `${path} has no key ${key}; its keys are ${keys.join(", ")}${hint ? ` (${hint})` : ""}.`;
  }
  return undefined;
}
const text = (value: unknown, path: string, max: number): string | undefined =>
  value === undefined || (typeof value === "string" && value.trim() !== "" && value.length <= max)
    ? undefined
    : `${path} is text of 1 to ${max} characters.`;
const columnName = (value: unknown, path: string): string | undefined =>
  typeof value === "string" && value !== "" && value.length <= 200
    ? undefined
    : `${path} names a column of the rows, as a string.`;
function oneOfKey(
  value: Plain,
  key: string,
  path: string,
  allowed: readonly string[],
): string | undefined {
  const found = value[key];
  if (typeof found === "string" && allowed.includes(found)) return undefined;
  return found === undefined
    ? `${path} needs ${key}, one of ${allowed.join(", ")}.`
    : `${path}.${key} is ${show(found)}; it is one of ${allowed.join(", ")}.`;
}

const numberSpec = /^(\+)?(,)?(?:\.(\d))?(~)?([dfs%])$/;
const timeDirectives = "YymdebBaHMq%";
function checkFormat(value: unknown, path: string, kind: "number" | "time"): string | undefined {
  if (value === undefined) return undefined;
  if (!isPlain(value)) return `${path} is a format such as {"kind": "${kind}"}.`;
  if (value["kind"] !== kind)
    return value["kind"] === "currency" || value["kind"] === "percent"
      ? `${path} is {"kind": "number"} with a spec and a prefix: ${value["kind"] === "currency" ? 'currency is {"kind": "number", "spec": ",d", "prefix": "$"}' : 'a percent is {"kind": "number", "spec": ".0%"} over ratios'}.`
      : `${path}.kind is ${kind} here.`;
  const keysProblem = closed(value, path, formatKeys[kind] ?? [], "a format");
  if (keysProblem) return keysProblem;
  const spec = value["spec"];
  if (kind === "time") {
    if (typeof spec !== "string" || spec === "" || spec.length > 40)
      return `${path}.spec is a strftime pattern such as %b %Y.`;
    const bad = spec.match(/%(.)/g)?.find((d) => !timeDirectives.includes(d.charAt(1)));
    return bad
      ? `${path}.spec uses ${bad}; its directives are ${[...timeDirectives].map((d) => `%${d}`).join(" ")}.`
      : undefined;
  }
  if (spec !== undefined && (typeof spec !== "string" || !numberSpec.test(spec)))
    return `${path}.spec is ${show(spec)}; it is one such as ,d or .1f or ~s (compact) or .0% (of ratios) or +.1%.`;
  for (const affix of ["prefix", "suffix"]) {
    const v = value[affix];
    if (v !== undefined && (typeof v !== "string" || v.length > 4))
      return `${path}.${affix} is at most 4 characters, such as $ or  ms.`;
  }
  return undefined;
}

function checkSplit(value: unknown, path: string): string | undefined {
  if (value === undefined) return undefined;
  return (
    closed(value, path, splitKeys, 'a split such as {"by": "region"}') ??
    columnName((value as Plain)["by"], `${path}.by`) ??
    text((value as Plain)["title"], `${path}.title`, maxTitle)
  );
}

function checkLabels(value: unknown, path: string): string | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length < 1 || value.length > 2)
    return `${path} is a list of 1 or 2 labels such as {"kind": "text", "text": "Target"}.`;
  for (const [index, label] of value.entries()) {
    const at = `${path}[${index}]`;
    if (!isPlain(label)) return `${at} is a label such as {"kind": "text", "text": "Target"}.`;
    const problem =
      oneOfKey(label, "kind", at, ["text", "column"]) ??
      closed(label, at, labelKeys[String(label["kind"])] ?? [], "a label");
    if (problem) return problem;
    const inner =
      label["kind"] === "text"
        ? (text(label["text"], `${at}.text`, maxTitle) ??
          (label["text"] === undefined ? `${at} needs text.` : undefined))
        : (columnName(label["column"], `${at}.column`) ??
          checkFormat(label["format"], `${at}.format`, "number"));
    if (inner) return inner;
  }
  return undefined;
}

function checkX(value: unknown, path: string): string | undefined {
  if (!isPlain(value)) return `${path} is an axis such as {"type": "band", "column": "week"}.`;
  const type = value["type"];
  return (
    oneOfKey(value, "type", path, ["time", "band", "linear", "log"]) ??
    closed(value, path, xKeys[String(type)] ?? [], "an axis", axisHints) ??
    columnName(value["column"], `${path}.column`) ??
    (value["period"] === undefined || periods.includes(value["period"] as Period)
      ? undefined
      : `${path}.period is one of ${periods.join(", ")}.`) ??
    text(value["title"], `${path}.title`, maxTitle) ??
    checkFormat(value["format"], `${path}.format`, type === "time" ? "time" : "number")
  );
}

function checkY(value: unknown, path: string): string | undefined {
  const problem =
    closed(value, path, yKeys, 'an axis such as {"title": "Signups"}', axisHints) ??
    ((value as Plain)["type"] === undefined
      ? undefined
      : oneOfKey(value as Plain, "type", path, ["linear", "log"])) ??
    text((value as Plain)["title"], `${path}.title`, maxTitle) ??
    checkFormat((value as Plain)["format"], `${path}.format`, "number");
  if (problem) return problem;
  const { min, max } = value as Plain;
  for (const [key, v] of [
    ["min", min],
    ["max", max],
  ] as const)
    if (v !== undefined && (typeof v !== "number" || !Number.isFinite(v)))
      return `${path}.${key} is a number.`;
  if (
    (value as Plain)["type"] === "log" &&
    ((typeof min === "number" && min <= 0) || (typeof max === "number" && max <= 0))
  )
    return `${path} is a log axis, so its min and max are above 0.`;
  if (typeof min === "number" && typeof max === "number" && min >= max)
    return `${path}.min is below its max.`;
  return undefined;
}

function checkMark(value: unknown, path: string, x: Plain, log: boolean): string | undefined {
  if (isPlain(value) && Array.isArray(value["y"]))
    return `${path}.y names one column; floating bars and bands are not in v1.`;
  const problem =
    closed(value, path, markKeys, 'a mark such as {"type": "bar", "y": "signups"}', markHints) ??
    oneOfKey(value as Plain, "type", path, markTypes) ??
    columnName((value as Plain)["y"], `${path}.y`) ??
    checkSplit((value as Plain)["group"], `${path}.group`) ??
    checkSplit((value as Plain)["stack"], `${path}.stack`) ??
    checkFormat((value as Plain)["format"], `${path}.format`, "number") ??
    text((value as Plain)["title"], `${path}.title`, maxTitle);
  if (problem) return problem;
  const mark = value as Mark;
  if ((value as Plain)["labels"] !== undefined && typeof (value as Plain)["labels"] !== "boolean")
    return `${path}.labels is true to write each value on its mark, or left out.`;
  if (mark.group && mark.stack) return `${path} splits with group or stack, not both.`;
  if (mark.stack && (mark.type === "line" || mark.type === "point"))
    return `${path} is a ${mark.type}, which group splits; stack is for bars and areas.`;
  const slotted = x["type"] === "band" || (x["type"] === "time" && x["period"] !== undefined);
  if (mark.type === "bar" && !slotted)
    return x["type"] === "time"
      ? `${path} is a bar over a time axis without a period; give axes.x[0] a period, or draw a line.`
      : `${path} is a bar over a ${String(x["type"])} axis; bars need a band axis or a time axis with a period.`;
  if (mark.stack && !slotted)
    return `${path} stacks areas over a ${String(x["type"])} axis; stacks need a band axis or a time axis with a period.`;
  if ((mark.type === "bar" || mark.type === "area") && log)
    return `${path} is a ${mark.type}, which measures from zero, and a log axis has none; draw a line or points.`;
  return undefined;
}

function checkAnnotation(value: unknown, path: string, sources: Plain): string | undefined {
  if (!isPlain(value))
    return `${path} is an annotation such as {"kind": "rule", "axis": "y", "value": "target"}.`;
  const kind = String(value["kind"]);
  const problem =
    oneOfKey(value, "kind", path, ["rule", "span"]) ??
    closed(value, path, annotationKeys[kind] ?? [], "an annotation", annotationHints) ??
    oneOfKey(value, "axis", path, ["x", "y"]);
  if (problem) return problem;
  if (kind === "rule") {
    const v = value["value"];
    if (typeof v === "number")
      return `${path}.value names a column, not a number; put the level in a one-row source such as {"kind": "data", "data": [{"target": ${v}}]} and name it with source.`;
    const columnProblem = columnName(v, `${path}.value`);
    if (columnProblem) return columnProblem;
  } else {
    const range = value["range"];
    if (
      !Array.isArray(range) ||
      range.length !== 2 ||
      !range.every((c) => typeof c === "string" && c !== "")
    )
      return `${path}.range names two columns, from and to, such as ["start", "end"].`;
  }
  const source = value["source"];
  if (source !== undefined && (typeof source !== "string" || !Object.hasOwn(sources, source)))
    return `${path}.source names ${show(source)}, which sources does not have; its sources are ${Object.keys(sources).join(", ")}.`;
  return checkLabels(value["labels"], `${path}.labels`);
}

function checkSources(value: unknown): string | undefined {
  if (!isPlain(value))
    return 'sources is an object of named sources, such as {"rows": {"kind": "data", "data": [...]}}.';
  const names = Object.keys(value);
  if (names.length < 1 || names.length > maxSources)
    return `sources holds 1 to ${maxSources} named sources.`;
  for (const name of names) {
    const path = `sources.${name}`;
    if (!idPattern.test(name)) return `${path} is named with 1 to 40 letters, digits, _ or -.`;
    const source = value[name];
    if (!isPlain(source))
      return `${path} is {"kind": "data", "data": [...]} or {"kind": "file", "file": "<file id>"}.`;
    const problem =
      oneOfKey(source, "kind", path, ["data", "file"]) ??
      closed(
        source,
        path,
        source["kind"] === "data" ? ["kind", "data"] : ["kind", "file", "columns"],
        "a source",
      );
    if (problem) return problem;
    if (source["kind"] === "file") {
      if (typeof source["file"] !== "string" || !idPattern.test(source["file"]))
        return `${path}.file is the file's id, as the upload answered it.`;
      const columns = source["columns"];
      if (columns === undefined) continue;
      if (!isPlain(columns))
        return `${path}.columns maps a column to its type, such as {"week": "date"}.`;
      for (const [column, type] of Object.entries(columns))
        if (!columnTypes.includes(type as ColumnType))
          return `${path}.columns.${column} is ${show(type)}; a column's type is one of ${columnTypes.join(", ")}.`;
      continue;
    }
    const data = source["data"];
    if (!Array.isArray(data) || data.length < 1)
      return `${path}.data is a list of 1 to ${maxRows} rows, such as [{"week": "W1", "signups": 240}].`;
    if (data.length > maxRows)
      return `${path}.data holds ${data.length} rows, over ${maxRows}; aggregate them first.`;
    for (const [index, row] of data.entries()) {
      if (!isPlain(row))
        return `${path}.data[${index}] is a row object, such as {"week": "W1", "signups": 240}.`;
      for (const [column, cell] of Object.entries(row))
        if (
          !(
            cell === null ||
            typeof cell === "string" ||
            typeof cell === "boolean" ||
            (typeof cell === "number" && Number.isFinite(cell))
          )
        )
          return `${path}.data[${index}].${column} is ${show(cell)}; a cell is text, a number, true, false or null.`;
    }
  }
  return undefined;
}

/** The definition's shape, against the names of the sources it may cite. */
function checkDefinition(value: unknown, sources: Plain): string | undefined {
  const problem =
    closed(
      value,
      "definition",
      definitionKeys,
      'an object such as {"source": "rows", "axes": {...}, "marks": [...]}',
      definitionHints,
    ) ??
    text((value as Plain)["title"], "definition.title", maxTitle) ??
    text((value as Plain)["note"], "definition.note", maxNote);
  if (problem) return problem;
  const definition = value as Plain;
  const source = definition["source"];
  if (typeof source !== "string" || !Object.hasOwn(sources, source))
    return `definition.source names ${show(source)}, which sources does not have; its sources are ${Object.keys(sources).join(", ")}.`;
  const axes = definition["axes"];
  const axesProblem = closed(
    axes,
    "definition.axes",
    ["x", "y"],
    'an object such as {"x": [{"type": "band", "column": "week"}]}',
  );
  if (axesProblem) return axesProblem;
  const { x, y } = axes as Plain;
  if (!Array.isArray(x) || x.length !== 1)
    return 'definition.axes.x is a list of exactly one axis, such as [{"type": "band", "column": "week"}].';
  const xProblem = checkX(x[0], "definition.axes.x[0]");
  if (xProblem) return xProblem;
  if (y !== undefined) {
    if (!Array.isArray(y) || y.length < 1)
      return 'definition.axes.y is a list of one axis, such as [{"title": "Signups"}].';
    if (y.length > 1)
      return "definition.axes.y holds one axis; a second y axis is not in v1, so draw the other measure as its own chart.";
    const yProblem = checkY(y[0], "definition.axes.y[0]");
    if (yProblem) return yProblem;
  }
  const log = Array.isArray(y) && isPlain(y[0]) && y[0]["type"] === "log";
  const marks = definition["marks"];
  if (!Array.isArray(marks) || marks.length < 1 || marks.length > maxMarks)
    return `definition.marks is a list of 1 to ${maxMarks} marks, such as [{"type": "bar", "y": "signups"}].`;
  for (const [index, mark] of marks.entries()) {
    const markProblem = checkMark(mark, `definition.marks[${index}]`, x[0] as Plain, log);
    if (markProblem) return markProblem;
  }
  if (marks.filter((mark: Mark) => mark.stack).length > 1)
    return "definition.marks stack one mark at most.";
  const annotations = definition["annotations"];
  if (annotations === undefined) return undefined;
  if (!Array.isArray(annotations) || annotations.length > maxAnnotations)
    return `definition.annotations is a list of at most ${maxAnnotations} rules and spans.`;
  for (const [index, annotation] of annotations.entries()) {
    const annotationProblem = checkAnnotation(
      annotation,
      `definition.annotations[${index}]`,
      sources,
    );
    if (annotationProblem) return annotationProblem;
  }
  return undefined;
}

// ---------------------------------------------------------------------------------------------
// Columns against rows

const isoDate =
  /^(\d{4})(?:-(\d{2})(?:-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?)?)?$/;
/** An ISO date as UTC milliseconds; a time without a zone is UTC, so every reader agrees. */
export function parseDate(value: unknown): number | undefined {
  if (typeof value !== "string") return undefined;
  const match = isoDate.exec(value.trim());
  if (!match) return undefined;
  const [, year, month = "01", day = "01", hour, minute, second = "00", zone] = match;
  const base = `${year}-${month}-${day}`;
  const ms = Date.parse(
    hour === undefined ? `${base}T00:00:00Z` : `${base}T${hour}:${minute}:${second}${zone ?? "Z"}`,
  );
  return Number.isNaN(ms) ? undefined : ms;
}

function columnsOf(rows: Row[]): string[] {
  const seen = new Set<string>();
  for (const row of rows) for (const key of Object.keys(row)) seen.add(key);
  return [...seen];
}

type RowsOf = (source: string) => Row[] | undefined;
type Need = "any" | "number" | "positive" | "date";

/** Undefined when `column` is in the rows and every cell of it fits `need`. */
function need(
  rows: Row[],
  source: string,
  column: string,
  path: string,
  kind: Need,
): string | undefined {
  const columns = columnsOf(rows);
  if (!columns.includes(column))
    return `${path} names ${column}, which no row of sources.${source} has; its columns are ${columns.join(", ")}.`;
  if (kind === "any") return undefined;
  for (const [index, row] of rows.entries()) {
    const cell = row[column];
    if (cell === null || cell === undefined) continue;
    const ok =
      kind === "date"
        ? parseDate(cell) !== undefined
        : typeof cell === "number" && (kind === "number" || cell > 0);
    if (ok) continue;
    const wants =
      kind === "date"
        ? "a time axis reads ISO dates such as 2026-03-01"
        : kind === "positive"
          ? "a log axis holds numbers above 0"
          : "that column holds numbers";
    return `${path} names ${column}, which holds ${show(cell)} in row ${index + 1} of sources.${source}; ${wants}.`;
  }
  return undefined;
}

/** The slot a date falls in, as UTC milliseconds of the slot's start. */
function floorTo(ms: number, period: Period): number {
  const d = new Date(ms);
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth();
  switch (period) {
    case "day":
      return Date.UTC(y, m, d.getUTCDate());
    case "week":
      // ISO weeks start on Monday.
      return Date.UTC(y, m, d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
    case "month":
      return Date.UTC(y, m, 1);
    case "quarter":
      return Date.UTC(y, m - (m % 3), 1);
    case "year":
      return Date.UTC(y, 0, 1);
  }
}
function nextSlot(ms: number, period: Period): number {
  const d = new Date(ms);
  const [y, m, day] = [d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()];
  switch (period) {
    case "day":
      return Date.UTC(y, m, day + 1);
    case "week":
      return Date.UTC(y, m, day + 7);
    case "month":
      return Date.UTC(y, m + 1, 1);
    case "quarter":
      return Date.UTC(y, m + 3, 1);
    case "year":
      return Date.UTC(y + 1, 0, 1);
  }
}

/** The series each mark draws, in order: a split mark draws one per value of its column. */
function seriesOf(
  definition: ChartDefinition,
  rows: Row[],
): { mark: number; value?: string; name: string }[] {
  const out: { mark: number; value?: string; name: string }[] = [];
  for (const [index, mark] of definition.marks.entries()) {
    const split = mark.group ?? mark.stack;
    if (!split) {
      out.push({ mark: index, name: mark.title ?? mark.y });
      continue;
    }
    const values = new Set<string>();
    for (const row of rows) {
      const cell = row[split.by];
      if (cell !== null && cell !== undefined) values.add(String(cell));
    }
    for (const value of values) out.push({ mark: index, value, name: value });
  }
  return out;
}

/** Every column the definition names, against rows where they are known. */
function checkColumns(definition: ChartDefinition, rowsOf: RowsOf): string | undefined {
  const main = rowsOf(definition.source);
  const x = definition.axes.x[0];
  const y = definition.axes.y?.[0];
  const xNeed: Need =
    x.type === "time"
      ? "date"
      : x.type === "band"
        ? "any"
        : x.type === "log"
          ? "positive"
          : "number";
  if (main) {
    const problem = need(main, definition.source, x.column, "definition.axes.x[0].column", xNeed);
    if (problem) return problem;
    for (const [index, mark] of definition.marks.entries()) {
      const path = `definition.marks[${index}]`;
      const split = mark.group ?? mark.stack;
      const markProblem =
        need(
          main,
          definition.source,
          mark.y,
          `${path}.y`,
          y?.type === "log" ? "positive" : "number",
        ) ??
        (split
          ? need(
              main,
              definition.source,
              split.by,
              `${path}.${mark.group ? "group" : "stack"}.by`,
              "any",
            )
          : undefined);
      if (markProblem) return markProblem;
      for (const [rowIndex, row] of main.entries()) {
        const cell = row[mark.y];
        if (typeof cell !== "number") continue;
        if ((y?.min !== undefined && cell < y.min) || (y?.max !== undefined && cell > y.max))
          return `${path}.y holds ${cell} in row ${rowIndex + 1}, outside axes.y[0]'s min and max; widen them or filter the rows.`;
      }
    }
    const series = seriesOf(definition, main).length;
    if (series > maxSeries)
      return `definition.marks draw ${series} series; a chart draws at most ${maxSeries}, so fold the rest into an Other row in the source.`;
    if (x.type === "time" && x.period) {
      const dates = main
        .map((row) => parseDate(row[x.column]))
        .filter((ms): ms is number => ms !== undefined);
      if (dates.length > 0) {
        let slots = 0;
        const last = floorTo(Math.max(...dates), x.period);
        for (
          let at = floorTo(Math.min(...dates), x.period);
          at <= last && slots <= maxSlots;
          at = nextSlot(at, x.period)
        )
          slots++;
        if (slots > maxSlots)
          return `definition.axes.x[0] spans more than ${maxSlots} ${x.period}s; aggregate to a longer period.`;
      }
    }
  }
  for (const [index, annotation] of (definition.annotations ?? []).entries()) {
    const source = annotation.source ?? definition.source;
    const rows = rowsOf(source);
    if (!rows) continue;
    const path = `definition.annotations[${index}]`;
    if (rows.length > maxAnnotations)
      return `${path} draws one ${annotation.kind} per row of sources.${source}, which holds ${rows.length}; keep at most ${maxAnnotations}.`;
    const kind: Need = annotation.axis === "y" ? "number" : xNeed === "positive" ? "number" : xNeed;
    const columns =
      annotation.kind === "rule"
        ? [["value", annotation.value]]
        : annotation.range.map((c, i) => [`range[${i}]`, c]);
    for (const [key, column] of columns) {
      const problem = need(rows, source, column ?? "", `${path}.${key}`, kind);
      if (problem) return problem;
    }
    for (const [labelIndex, label] of (annotation.labels ?? []).entries()) {
      if (label.kind !== "column") continue;
      const problem = need(
        rows,
        source,
        label.column,
        `${path}.labels[${labelIndex}].column`,
        "any",
      );
      if (problem) return problem;
    }
  }
  return undefined;
}

/** The sources the definition reads: its own, and each annotation's. */
function citedNames(definition: ChartDefinition): string[] {
  return [
    ...new Set([
      definition.source,
      ...(definition.annotations ?? []).map((a) => a.source ?? definition.source),
    ]),
  ];
}

/**
 * Undefined when valid; else one message. Checks both shapes, that `definition.source` and every
 * annotation's `source` name a source, and, for inline rows, every column the definition names.
 * A file's columns are checked when its rows are read (`chartRows`).
 */
export function checkChart(definition: unknown, sources: unknown): string | undefined {
  const problem = checkSources(sources) ?? checkDefinition(definition, sources as Plain);
  if (problem) return problem;
  const known = sources as ChartSources;
  return checkColumns(definition as ChartDefinition, (name) => {
    const source = known[name];
    return source?.kind === "data" ? source.data : undefined;
  });
}

// ---------------------------------------------------------------------------------------------
// Patching

const unsafeKeys = new Set(["__proto__", "constructor", "prototype"]);

/**
 * A small change without resending the definition: `[{path, value}]`, where a path is dotted under
 * the chart (`definition.title`, `definition.marks.0.y`, `sources.rows.data.2.signups`) and an
 * array index may be its length, to append. An entry without `value` removes what the path names.
 * Inputs are untouched; checking the result is the caller's job.
 */
export function patchChart(
  chart: { definition: unknown; sources: unknown },
  patch: unknown,
): { definition: unknown; sources: unknown } | string {
  if (!Array.isArray(patch) || patch.length < 1 || patch.length > maxPatches)
    return `patch is a list of 1 to ${maxPatches} changes, such as [{"path": "definition.title", "value": "Signups by week"}].`;
  const next: Plain = structuredClone({ definition: chart.definition, sources: chart.sources });
  for (const [index, entry] of patch.entries()) {
    const at = `patch[${index}]`;
    const problem = closed(
      entry,
      at,
      ["path", "value"],
      'a change such as {"path": "definition.title", "value": "Signups"}',
    );
    if (problem) return problem;
    const { path } = entry as Plain;
    if (typeof path !== "string" || path === "")
      return `${at}.path is a dotted path such as definition.marks.0.y.`;
    const segments = path.split(".");
    if (segments[0] !== "definition" && segments[0] !== "sources")
      return `${at}.path ${path} starts with definition or sources.`;
    if (segments.some((segment) => segment === "" || unsafeKeys.has(segment)))
      return `${at}.path ${path} has an empty or reserved step; name each key or index between dots.`;
    let container: unknown = next;
    for (const [depth, segment] of segments.slice(0, -1).entries()) {
      const child = childAt(container, segment);
      if (!isPlain(child) && !Array.isArray(child))
        return `${at}.path ${path} goes through ${segments.slice(0, depth + 1).join(".")}, which the chart does not have.`;
      container = child;
    }
    const last = segments.at(-1) ?? "";
    const remove = !("value" in (entry as Plain));
    const value = (entry as Plain)["value"];
    if (Array.isArray(container)) {
      if (!/^\d+$/.test(last))
        return `${at}.path ${path} ends in ${last}, where a list takes an index.`;
      const i = Number(last);
      if (i > container.length || (remove && i >= container.length))
        return `${at}.path ${path} reaches index ${i} of a list of ${container.length}.`;
      if (remove) container.splice(i, 1);
      else container[i] = structuredClone(value);
    } else if (isPlain(container)) {
      if (remove) {
        if (!Object.hasOwn(container, last)) return `${at}.path ${path} names nothing to remove.`;
        delete container[last];
      } else container[last] = structuredClone(value);
    }
  }
  return { definition: next["definition"], sources: next["sources"] };
}
function childAt(container: unknown, segment: string): unknown {
  if (Array.isArray(container))
    return /^\d+$/.test(segment) ? container[Number(segment)] : undefined;
  return isPlain(container) && Object.hasOwn(container, segment) ? container[segment] : undefined;
}

// ---------------------------------------------------------------------------------------------
// Rows

/**
 * The rows the chart draws from `definition.source`, and in `cited` every source the chart reads
 * by name (annotations' too), inline or read from a CSV file through `fileText`. A file's columns
 * are checked here, since `checkChart` cannot see them.
 */
export function chartRows(
  definition: ChartDefinition,
  sources: ChartSources,
  fileText: (file: string) => string | undefined,
): { rows: Row[]; cited: Record<string, Row[]> } | { problem: string } {
  const cited: Record<string, Row[]> = {};
  for (const name of citedNames(definition)) {
    const source = sources[name];
    if (!source) return { problem: `The chart cites source ${name}, which it does not have.` };
    if (source.kind === "data") {
      cited[name] = source.data;
      continue;
    }
    const csv = fileText(source.file);
    if (csv === undefined)
      return {
        problem: `File ${source.file} is not uploaded yet; upload it, then cite the id the upload answers.`,
      };
    const read = csvToRows(csv, source.columns);
    if ("problem" in read) return { problem: `sources.${name}: ${read.problem}` };
    if (read.rows.length === 0)
      return { problem: `sources.${name}: The CSV file has a header and no rows.` };
    cited[name] = read.rows;
  }
  const problem = checkColumns(definition, (name) => cited[name]);
  if (problem) return { problem };
  return { rows: cited[definition.source] ?? [], cited };
}

// ---------------------------------------------------------------------------------------------
// Formatting

const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const monthNames = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const pad = (n: number) => String(n).padStart(2, "0");

function strftime(ms: number, spec: string): string {
  const d = new Date(ms);
  return spec.replace(/%(.)/g, (_, c: string) => {
    switch (c) {
      case "Y":
        return String(d.getUTCFullYear());
      case "y":
        return pad(d.getUTCFullYear() % 100);
      case "m":
        return pad(d.getUTCMonth() + 1);
      case "d":
        return pad(d.getUTCDate());
      case "e":
        return String(d.getUTCDate());
      case "b":
        return months[d.getUTCMonth()] ?? "";
      case "B":
        return monthNames[d.getUTCMonth()] ?? "";
      case "a":
        return days[d.getUTCDay()] ?? "";
      case "H":
        return pad(d.getUTCHours());
      case "M":
        return pad(d.getUTCMinutes());
      case "q":
        return String(Math.floor(d.getUTCMonth() / 3) + 1);
      default:
        return c;
    }
  });
}

/** Digits with thousands commas, by hand so every runtime prints the same. */
function grouped(fixed: string): string {
  const [whole = "", fraction] = fixed.split(".");
  const withCommas = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return fraction === undefined ? withCommas : `${withCommas}.${fraction}`;
}
const trimZeros = (fixed: string) => (fixed.includes(".") ? fixed.replace(/\.?0+$/, "") : fixed);

function compact(abs: number, digits: number, trim: boolean): string {
  const units: [number, string][] = [
    [1e12, "T"],
    [1e9, "B"],
    [1e6, "M"],
    [1e3, "k"],
  ];
  const [scale, unit] = units.find(([s]) => abs >= s) ?? [1, ""];
  const scaled = abs / scale;
  const decimals = Math.max(0, digits - 1 - Math.floor(Math.log10(Math.max(scaled, 1))));
  const fixed = scaled.toFixed(decimals);
  return (trim ? trimZeros(fixed) : fixed) + unit;
}

/** A number as the format says, or plainly: commas, at most `decimals` places, trailing zeros off. */
export function formatNumber(value: number, format?: NumberFormat, decimals = 2): string {
  const match = numberSpec.exec(format?.spec ?? "");
  const sign = value < 0 ? "-" : match?.[1] && value > 0 ? "+" : "";
  const abs = Math.abs(value);
  let body: string;
  if (!match) body = grouped(trimZeros(abs.toFixed(decimals)));
  else {
    const [, , comma, precision, tilde, type] = match;
    const p = precision === undefined ? undefined : Number(precision);
    const withCommas = (s: string) => (comma ? grouped(s) : s);
    switch (type) {
      case "d":
        body = withCommas(Math.round(abs).toFixed(0));
        break;
      case "f":
        body = withCommas(tilde ? trimZeros(abs.toFixed(p ?? 2)) : abs.toFixed(p ?? 2));
        break;
      case "%":
        body = `${withCommas(tilde ? trimZeros((abs * 100).toFixed(p ?? 0)) : (abs * 100).toFixed(p ?? 0))}%`;
        break;
      default:
        body = compact(abs, p ?? 3, tilde !== undefined || p === undefined);
    }
  }
  if (Number(body.replace(/[^\d.]/g, "")) === 0)
    return `${format?.prefix ?? ""}${body}${format?.suffix ?? ""}`;
  return `${sign}${format?.prefix ?? ""}${body}${format?.suffix ?? ""}`;
}

// ---------------------------------------------------------------------------------------------
// Scales

/** About `count` round ticks over [lo, hi], at 1, 2 or 5 times a power of ten. */
function niceTicks(lo: number, hi: number, count = 5): { ticks: number[]; step: number } {
  if (!(hi > lo)) [lo, hi] = lo === 0 ? [0, 1] : [lo - Math.abs(lo) * 0.1, hi + Math.abs(hi) * 0.1];
  const raw = (hi - lo) / count;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * power).find((s) => s >= raw) ?? 10 * power;
  const ticks: number[] = [];
  const first = Math.floor(lo / step + 1e-9);
  const last = Math.ceil(hi / step - 1e-9);
  for (let i = first; i <= last; i++) ticks.push(Number((i * step).toPrecision(12)));
  return { ticks, step };
}
function logTicks(lo: number, hi: number): number[] {
  const from = Math.floor(Math.log10(lo));
  const to = Math.max(Math.ceil(Math.log10(hi)), from + 1);
  const ticks: number[] = [];
  for (let e = from; e <= to; e++) {
    ticks.push(Number((10 ** e).toPrecision(12)));
    if (to - from <= 2 && e < to)
      ticks.push(Number((2 * 10 ** e).toPrecision(12)), Number((5 * 10 ** e).toPrecision(12)));
  }
  return ticks.toSorted((a, b) => a - b);
}

type Scale = { ticks: number[]; at: (value: number) => number; step: number; log: boolean };
function linearScale(
  values: number[],
  from: number,
  to: number,
  log: boolean,
  pin: { min?: number; max?: number },
): Scale {
  const finite = values.filter((v) => Number.isFinite(v) && (!log || v > 0));
  let lo = pin.min ?? (finite.length ? Math.min(...finite) : log ? 1 : 0);
  let hi = pin.max ?? (finite.length ? Math.max(...finite) : log ? 10 : 1);
  if (log) {
    const ticks = logTicks(Math.max(lo, Number.MIN_VALUE), Math.max(hi, lo * 10));
    lo = ticks[0] ?? 1;
    hi = ticks.at(-1) ?? 10;
    const span = Math.log10(hi) - Math.log10(lo) || 1;
    return {
      ticks,
      step: 1,
      log,
      at: (v) => from + ((Math.log10(Math.max(v, lo)) - Math.log10(lo)) / span) * (to - from),
    };
  }
  const { ticks, step } = niceTicks(lo, hi);
  if (pin.min === undefined) lo = Math.min(lo, ticks[0] ?? lo);
  if (pin.max === undefined) hi = Math.max(hi, ticks.at(-1) ?? hi);
  if (!(hi > lo)) hi = lo + 1;
  const inside = ticks.filter((t) => t >= lo - 1e-9 && t <= hi + 1e-9);
  return { ticks: inside, step, log, at: (v) => from + ((v - lo) / (hi - lo)) * (to - from) };
}

/** Places a tick label needs: from the step, or on a log axis from the tick itself. */
const tickDecimals = (tick: number, scale: Scale) =>
  Math.max(0, -Math.floor(Math.log10(scale.log ? Math.abs(tick) || 1 : scale.step)));

function periodLabel(ms: number, period: Period, multiYear: boolean): string {
  switch (period) {
    case "day":
    case "week":
      return strftime(ms, multiYear ? "%b %e, %Y" : "%b %e");
    case "month":
      return strftime(ms, multiYear ? "%b %Y" : "%b");
    case "quarter":
      return strftime(ms, "Q%q %Y");
    case "year":
      return strftime(ms, "%Y");
  }
}

/** Round time ticks over a continuous time axis, at the coarsest interval that gives a few. */
function timeTicks(lo: number, hi: number): { at: number; label: string }[] {
  const day = 86_400_000;
  const steps: [Period, number, number][] = [
    ["day", 1, day],
    ["day", 2, 2 * day],
    ["week", 1, 7 * day],
    ["month", 1, 30 * day],
    ["month", 3, 91 * day],
    ["month", 6, 182 * day],
    ["year", 1, 365 * day],
    ["year", 2, 730 * day],
    ["year", 5, 1826 * day],
    ["year", 10, 3652 * day],
    ["year", 50, 18262 * day],
  ];
  const [period, every] = steps.find(([, , ms]) => (hi - lo) / ms <= 6) ?? ["year", 100, 0];
  const out: { at: number; label: string }[] = [];
  let at = floorTo(lo, period);
  if (at < lo) at = nextSlot(at, period);
  const multiYear = new Date(lo).getUTCFullYear() !== new Date(hi).getUTCFullYear();
  for (let i = 0; at <= hi && out.length < 60; at = nextSlot(at, period), i++) {
    const d = new Date(at);
    const unit =
      period === "year"
        ? d.getUTCFullYear()
        : period === "month"
          ? d.getUTCFullYear() * 12 + d.getUTCMonth()
          : i;
    if (unit % every !== 0) continue;
    out.push({ at, label: periodLabel(at, period, multiYear) });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Drawing

/** The series colours: the dataviz reference palette's first six, which pass its CVD checks. */
export const chartPalette = [
  "#257de0",
  "#f47230",
  "#00b894",
  "#f2a600",
  "#ee7fac",
  "#008a17",
] as const;

type Inks = {
  series: (index: number) => string;
  ink: string;
  muted: string;
  rule: string;
  axis: string;
  paper: string;
};
function inks(mode: "css" | "print"): Inks {
  const css = mode === "css";
  const token = (name: string, hex: string) => (css ? `var(--${name}, ${hex})` : hex);
  return {
    series: (i) => {
      const hex = chartPalette[i % chartPalette.length] ?? chartPalette[0];
      return css ? `var(--chart-${(i % chartPalette.length) + 1}, ${hex})` : hex;
    },
    ink: token("ink", "#15171a"),
    muted: token("ink-muted", "#50555c"),
    rule: token("rule", "#e4e5e8"),
    axis: token("rule-strong", "#cfd1d6"),
    paper: token("paper", "#ffffff"),
  };
}
/** Text inside a filled mark: white or near-black by the fill's lightness, the same in both themes. */
function onFill(index: number): string {
  const hex = chartPalette[index % chartPalette.length] ?? chartPalette[0];
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [
    number,
    number,
    number,
  ];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.55 ? "#15171a" : "#ffffff";
}

const escapeXml = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c,
  );
const n = (value: number) => String(Math.round(value * 100) / 100 + 0);
/** A width estimate for text in the UI face: no layout engine runs here. */
const textWidth = (value: string, size: number) => value.length * size * 0.56;
function fit(value: string, width: number, size: number): string {
  if (textWidth(value, size) <= width) return value;
  const chars = Math.max(1, Math.floor(width / (size * 0.56)) - 1);
  return `${value.slice(0, chars)}…`;
}
function wrap(value: string, width: number, size: number, lines: number): string[] {
  const out: string[] = [];
  let line = "";
  for (const word of value.split(/\s+/)) {
    const next = line ? `${line} ${word}` : word;
    if (textWidth(next, size) <= width || !line) line = next;
    else {
      out.push(line);
      line = word;
    }
  }
  if (line) out.push(line);
  if (out.length > lines) {
    const kept = out.slice(0, lines);
    kept[lines - 1] = fit(`${kept[lines - 1]} ${out.slice(lines).join(" ")}`, width, size);
    return kept;
  }
  return out;
}

const width = 640;
const height = 360;
const font = "'Funnel Sans', system-ui, sans-serif";

type Point = { x: number; value: number; slot: number; row: Row };
type Drawn = { name: string; mark: Mark; color: number; points: Point[] };

/**
 * The chart as a standalone SVG. `colors: "css"` paints with the page's custom properties and hex
 * fallbacks, so it follows the light or dark theme; `"print"` paints plain hex, for exports where
 * no stylesheet applies. `cited` holds the rows of sources annotations name besides the chart's own.
 */
/** A mark's series and place on x, which the page turns into a comment anchor (src/ui/blocks.ts). */
const datum = (series: string, at: string) =>
  ` data-series="${escapeXml(series)}" data-x="${escapeXml(at)}"`;

export function renderChart(
  definition: ChartDefinition,
  rows: Row[],
  options: { colors: "css" | "print"; cited?: Record<string, Row[]> },
): string {
  const c = inks(options.colors);
  const x = definition.axes.x[0];
  const yAxis = definition.axes.y?.[0];
  const logY = yAxis?.type === "log";
  const title =
    definition.title ?? `${definition.marks.map((m) => m.title ?? m.y).join(", ")} by ${x.column}`;
  const parts: string[] = [];

  // Header: title, note, legend.
  let top = 24;
  const header: string[] = [];
  if (definition.title)
    header.push(
      `<text x="16" y="${top}" font-size="15" font-weight="600" fill="${c.ink}">${escapeXml(fit(definition.title, width - 32, 15))}</text>`,
    );
  else top -= 18;
  if (definition.note)
    for (const noteLine of wrap(definition.note, width - 32, 12, 3)) {
      top += 17;
      header.push(
        `<text x="16" y="${top}" font-size="12" fill="${c.muted}">${escapeXml(noteLine)}</text>`,
      );
    }

  // Slots for a band or a time axis with a period; continuous positions otherwise.
  const slotKey = (cell: unknown): string | undefined => {
    if (cell === null || cell === undefined) return undefined;
    if (x.type === "band") return String(cell);
    const ms = parseDate(cell);
    return ms === undefined || x.type !== "time" || !x.period
      ? undefined
      : String(floorTo(ms, x.period));
  };
  const slotted = x.type === "band" || (x.type === "time" && x.period !== undefined);
  const slots: string[] = [];
  if (x.type === "band") {
    for (const row of rows) {
      const key = slotKey(row[x.column]);
      if (key !== undefined && !slots.includes(key)) slots.push(key);
    }
  } else if (x.type === "time" && x.period) {
    const dates = rows
      .map((row) => parseDate(row[x.column]))
      .filter((ms): ms is number => ms !== undefined);
    if (dates.length) {
      const last = floorTo(Math.max(...dates), x.period);
      for (
        let at = floorTo(Math.min(...dates), x.period);
        at <= last && slots.length < maxSlots;
        at = nextSlot(at, x.period)
      )
        slots.push(String(at));
    }
  }
  const slotIndex = new Map(slots.map((key, index) => [key, index]));
  const xNumber = (cell: unknown): number | undefined =>
    x.type === "time"
      ? parseDate(cell)
      : typeof cell === "number" && (x.type !== "log" || cell > 0)
        ? cell
        : undefined;

  // Series, in mark order; one colour each, in fixed order.
  const series: Drawn[] = seriesOf(definition, rows).map((s, index) => {
    const mark = definition.marks[s.mark] as Mark;
    const split = mark.group ?? mark.stack;
    const points: Point[] = [];
    for (const row of rows) {
      if (split && String(row[split.by]) !== s.value) continue;
      const value = row[mark.y];
      if (typeof value !== "number" || !Number.isFinite(value) || (logY && value <= 0)) continue;
      if (slotted) {
        const key = slotKey(row[x.column]);
        const slot = key === undefined ? undefined : slotIndex.get(key);
        if (slot !== undefined) points.push({ x: slot, value, slot, row });
      } else {
        const at = xNumber(row[x.column]);
        if (at !== undefined) points.push({ x: at, value, slot: -1, row });
      }
    }
    // Rows may come in any order: lines join points left to right.
    return { name: s.name, mark, color: index, points: points.toSorted((a, b) => a.x - b.x) };
  });

  // Legend, when there is more than one series.
  if (series.length > 1) {
    top += 22;
    let lx = 16;
    const legend: string[] = [];
    const splitTitle = definition.marks
      .map((m) => (m.group ?? m.stack)?.title)
      .find((t) => t !== undefined);
    if (splitTitle) {
      legend.push(
        `<text x="${lx}" y="${top}" font-size="12" fill="${c.muted}">${escapeXml(splitTitle)}</text>`,
      );
      lx += textWidth(splitTitle, 12) + 12;
    }
    for (const s of series) {
      const label = fit(s.name, 160, 12);
      const w = 18 + textWidth(label, 12) + 14;
      if (lx + w > width - 16 && lx > 16) {
        top += 18;
        lx = 16;
      }
      const fill = c.series(s.color);
      legend.push(
        s.mark.type === "line"
          ? `<line x1="${n(lx)}" y1="${top - 4}" x2="${n(lx + 12)}" y2="${top - 4}" stroke="${fill}" stroke-width="2" stroke-linecap="round"/>`
          : s.mark.type === "point"
            ? `<circle cx="${n(lx + 6)}" cy="${top - 4}" r="4" fill="${fill}"/>`
            : `<rect x="${n(lx + 1)}" y="${top - 9}" width="10" height="10" rx="2" fill="${fill}"/>`,
        `<text x="${n(lx + 18)}" y="${top}" font-size="12" fill="${c.ink}">${escapeXml(label)}</text>`,
      );
      lx += w;
    }
    header.push(`<g class="legend">${legend.join("")}</g>`);
  }
  parts.push(...header);

  // The y values the axis must hold: stacks by their totals, bars and areas from zero.
  const annotationRows = (a: Annotation) =>
    a.source === undefined || a.source === definition.source
      ? rows
      : (options.cited?.[a.source] ?? []);
  const yValues: number[] = [];
  const stackTotals = new Map<number, { up: number; down: number }>();
  for (const s of series) {
    for (const p of s.points) {
      if (s.mark.stack) {
        const total = stackTotals.get(p.slot) ?? { up: 0, down: 0 };
        if (p.value >= 0) total.up += p.value;
        else total.down += p.value;
        stackTotals.set(p.slot, total);
      } else yValues.push(p.value);
    }
    if (!logY && (s.mark.type === "bar" || s.mark.type === "area")) yValues.push(0);
  }
  for (const total of stackTotals.values()) yValues.push(total.up, total.down);
  for (const a of definition.annotations ?? []) {
    if (a.axis !== "y") continue;
    const columns = a.kind === "rule" ? [a.value] : a.range;
    for (const row of annotationRows(a))
      for (const column of columns) {
        const v = row[column];
        if (typeof v === "number" && Number.isFinite(v)) yValues.push(v);
      }
  }

  // Plot box: room for tick labels on the left, the y title above, x labels and title below.
  const yFormat = yAxis?.format;
  const pin = {
    ...(yAxis?.min !== undefined ? { min: yAxis.min } : {}),
    ...(yAxis?.max !== undefined ? { max: yAxis.max } : {}),
  };
  const plotTop = top + (yAxis?.title ? 34 : 20);
  const plotBottom = height - (x.title ? 46 : 28);
  const yScale = linearScale(yValues, plotBottom, plotTop, logY, pin);
  const yCompact = !yFormat && Math.max(...yScale.ticks.map(Math.abs)) >= 10_000;
  const yLabel = (v: number, format = yFormat) =>
    format
      ? formatNumber(v, format)
      : yCompact
        ? `${v < 0 ? "-" : ""}${compact(Math.abs(v), 3, true)}`
        : formatNumber(v, undefined, tickDecimals(v, yScale));
  const tickLabels = yScale.ticks.map((t) => yLabel(t));
  const left = Math.max(32, 16 + Math.max(...tickLabels.map((t) => textWidth(t, 11))) + 8);
  const right = width - 16;
  const plotWidth = right - left;
  const slotWidth = slotted ? plotWidth / Math.max(1, slots.length) : 0;
  const slotCenter = (slot: number) => left + (slot + 0.5) * slotWidth;

  let xAt: (value: number) => number = slotCenter;
  let xTicks: { at: number; label: string }[] = [];
  if (slotted) {
    const multiYear =
      x.type === "time" &&
      slots.length > 0 &&
      new Date(Number(slots[0])).getUTCFullYear() !==
        new Date(Number(slots.at(-1))).getUTCFullYear();
    const labels = slots.map((key) =>
      x.type === "band"
        ? key
        : x.format
          ? strftime(Number(key), x.format.spec)
          : periodLabel(Number(key), x.period ?? "day", multiYear),
    );
    const widest = Math.max(...labels.map((l) => textWidth(l, 11)), 1);
    const every =
      x.type === "band"
        ? Math.max(1, Math.ceil((Math.min(widest, 120) + 8) / slotWidth))
        : Math.max(1, Math.ceil((widest + 8) / slotWidth));
    xTicks = labels.flatMap((label, i) =>
      i % every === 0
        ? [
            {
              at: slotCenter(i),
              label:
                x.type === "band" ? fit(label, Math.max(slotWidth * every - 6, 24), 11) : label,
            },
          ]
        : [],
    );
  } else {
    const values = rows
      .map((row) => xNumber(row[x.column]))
      .filter((v): v is number => v !== undefined);
    for (const a of definition.annotations ?? []) {
      if (a.axis !== "x") continue;
      for (const row of annotationRows(a))
        for (const column of a.kind === "rule" ? [a.value] : a.range) {
          const v = xNumber(row[column]);
          if (v !== undefined) values.push(v);
        }
    }
    if (x.type === "time") {
      let lo = values.length ? Math.min(...values) : 0;
      let hi = values.length ? Math.max(...values) : 86_400_000;
      if (hi === lo) [lo, hi] = [lo - 86_400_000, hi + 86_400_000];
      xAt = (v) => left + ((v - lo) / (hi - lo)) * plotWidth;
      xTicks = timeTicks(lo, hi).map((t) => ({
        at: xAt(t.at),
        label: x.format ? strftime(t.at, x.format.spec) : t.label,
      }));
    } else {
      const scale = linearScale(values, left, right, x.type === "log", {});
      xAt = scale.at;
      xTicks = scale.ticks.map((t) => ({
        at: scale.at(t),
        label: x.format
          ? formatNumber(t, x.format)
          : formatNumber(t, undefined, tickDecimals(t, scale)),
      }));
    }
  }
  const xOf = (p: Point) => (slotted ? slotCenter(p.slot) : xAt(p.x));
  /** An annotation's x position from a cell: a band's category, a period's slot, or a number or date. */
  const xFromCell = (cell: unknown): { at: number; from: number; to: number } | undefined => {
    if (slotted) {
      const key = slotKey(cell);
      const slot = key === undefined ? undefined : slotIndex.get(key);
      if (slot === undefined) return undefined;
      return {
        at: slotCenter(slot),
        from: left + slot * slotWidth,
        to: left + (slot + 1) * slotWidth,
      };
    }
    const v = xNumber(cell);
    return v === undefined ? undefined : { at: xAt(v), from: xAt(v), to: xAt(v) };
  };

  // Grid and y axis.
  const grid: string[] = [];
  for (const [i, t] of yScale.ticks.entries()) {
    const y = n(yScale.at(t));
    grid.push(
      `<line x1="${n(left)}" y1="${y}" x2="${n(right)}" y2="${y}" stroke="${t === 0 && !logY ? c.axis : c.rule}" stroke-width="1"/>`,
      `<text x="${n(left - 8)}" y="${y}" dy="0.32em" text-anchor="end" font-size="11" fill="${c.muted}">${escapeXml(tickLabels[i] ?? "")}</text>`,
    );
  }
  grid.push(
    `<line x1="${n(left)}" y1="${n(plotBottom)}" x2="${n(right)}" y2="${n(plotBottom)}" stroke="${c.axis}" stroke-width="1"/>`,
  );
  if (yAxis?.title)
    grid.push(
      `<text x="${n(left)}" y="${n(plotTop - 14)}" font-size="11" fill="${c.muted}">${escapeXml(fit(yAxis.title, plotWidth, 11))}</text>`,
    );
  for (const t of xTicks) {
    // A tick at the plot's edge keeps its label inside the frame.
    const half = textWidth(t.label, 11) / 2;
    const anchor = t.at + half > width - 4 ? "end" : t.at - half < 4 ? "start" : "middle";
    grid.push(
      `<text x="${n(t.at)}" y="${n(plotBottom + 18)}" text-anchor="${anchor}" font-size="11" fill="${c.muted}">${escapeXml(t.label)}</text>`,
    );
  }
  if (x.title)
    grid.push(
      `<text x="${n(left + plotWidth / 2)}" y="${n(plotBottom + 38)}" text-anchor="middle" font-size="11" fill="${c.muted}">${escapeXml(fit(x.title, plotWidth, 11))}</text>`,
    );
  parts.push(`<g class="axes">${grid.join("")}</g>`);

  // Spans sit under the marks; rules and their labels over them.
  const below: string[] = [];
  const above: string[] = [];
  const labelText = (a: Annotation, row: Row) =>
    (a.labels ?? [])
      .map((l) => {
        if (l.kind === "text") return l.text;
        const cell = row[l.column];
        return typeof cell === "number"
          ? formatNumber(cell, l.format ?? yFormat)
          : cell === null || cell === undefined
            ? ""
            : String(cell);
      })
      .filter((t) => t !== "")
      .join(" · ");
  for (const a of definition.annotations ?? []) {
    for (const row of annotationRows(a).slice(0, maxAnnotations)) {
      const label = labelText(a, row);
      if (a.axis === "y") {
        const cells = a.kind === "rule" ? [row[a.value]] : [row[a.range[0]], row[a.range[1]]];
        if (!cells.every((v) => typeof v === "number" && Number.isFinite(v) && (!logY || v > 0)))
          continue;
        const [y1, y2] = (cells as number[]).map((v) => yScale.at(v)) as [number, number?];
        if (a.kind === "rule") {
          above.push(
            `<line x1="${n(left)}" y1="${n(y1)}" x2="${n(right)}" y2="${n(y1)}" stroke="${c.muted}" stroke-width="1" stroke-dasharray="4 3"/>`,
          );
          if (label)
            above.push(
              `<text x="${n(right)}" y="${n(y1 - 5)}" text-anchor="end" font-size="11" fill="${c.muted}">${escapeXml(fit(label, plotWidth / 2, 11))}</text>`,
            );
        } else {
          const [lo, hi] = [Math.min(y1, y2 ?? y1), Math.max(y1, y2 ?? y1)];
          below.push(
            `<rect class="span" x="${n(left)}" y="${n(lo)}" width="${n(plotWidth)}" height="${n(hi - lo)}" fill="${c.ink}" fill-opacity="0.06"/>`,
          );
          if (label)
            above.push(
              `<text x="${n(left + 6)}" y="${n(lo + 14)}" font-size="11" fill="${c.muted}">${escapeXml(fit(label, plotWidth / 2, 11))}</text>`,
            );
        }
        continue;
      }
      if (a.kind === "rule") {
        const at = xFromCell(row[a.value]);
        if (!at) continue;
        above.push(
          `<line x1="${n(at.at)}" y1="${n(plotTop)}" x2="${n(at.at)}" y2="${n(plotBottom)}" stroke="${c.muted}" stroke-width="1" stroke-dasharray="4 3"/>`,
        );
        if (label) {
          const flip = at.at > left + plotWidth * 0.7;
          above.push(
            `<text x="${n(at.at + (flip ? -5 : 5))}" y="${n(plotTop + 10)}"${flip ? ' text-anchor="end"' : ""} font-size="11" fill="${c.muted}">${escapeXml(fit(label, plotWidth / 3, 11))}</text>`,
          );
        }
      } else {
        const from = xFromCell(row[a.range[0]]);
        const to = xFromCell(row[a.range[1]]);
        if (!from || !to) continue;
        const [x1, x2] = [Math.min(from.from, to.from), Math.max(from.to, to.to)];
        below.push(
          `<rect class="span" x="${n(x1)}" y="${n(plotTop)}" width="${n(Math.max(x2 - x1, 1))}" height="${n(plotBottom - plotTop)}" fill="${c.ink}" fill-opacity="0.06"/>`,
        );
        if (label)
          above.push(
            `<text x="${n(x1 + 5)}" y="${n(plotTop + 10)}" font-size="11" fill="${c.muted}">${escapeXml(fit(label, Math.max(x2 - x1 - 8, 40), 11))}</text>`,
          );
      }
    }
  }
  parts.push(...below);

  // Marks.
  const marks: string[] = [];
  const labels: string[] = [];
  // A value label keeps clear of a rule or gridline it crosses.
  const halo = ` stroke="${c.paper}" stroke-width="3" stroke-linejoin="round" paint-order="stroke"`;
  const valueLabel = (s: Drawn, v: number) => formatNumber(v, s.mark.format ?? yFormat);
  const zero = logY ? plotBottom : yScale.at(0);

  // Bars: one dodge unit per unstacked series, one per stacked mark.
  const bars = series.filter((s) => s.mark.type === "bar");
  const units: Drawn[][] = [];
  for (const s of bars) {
    const stackUnit = s.mark.stack ? units.find((u) => u[0]?.mark === s.mark) : undefined;
    if (stackUnit) stackUnit.push(s);
    else units.push([s]);
  }
  if (units.length) {
    const gap = 2;
    const thickness = Math.max(
      1,
      Math.min(24, (slotWidth * 0.72 - gap * (units.length - 1)) / units.length),
    );
    const total = units.length * thickness + (units.length - 1) * gap;
    for (const [u, unit] of units.entries()) {
      const offset = -total / 2 + u * (thickness + gap);
      const base = new Map<number, { up: number; down: number }>();
      for (const [layer, s] of unit.entries()) {
        for (const p of s.points) {
          const x0 = slotCenter(p.slot) + offset;
          let from = 0;
          if (s.mark.stack) {
            const b = base.get(p.slot) ?? { up: 0, down: 0 };
            from = p.value >= 0 ? b.up : b.down;
            if (p.value >= 0) b.up += p.value;
            else b.down += p.value;
            base.set(p.slot, b);
          }
          let y0 = s.mark.stack ? yScale.at(from) : zero;
          const y1 = yScale.at(from + p.value);
          // The surface gap between stacked segments: each one after the first gives up 2px.
          if (s.mark.stack && layer > 0 && from !== 0)
            y0 +=
              p.value >= 0
                ? -Math.min(gap, Math.abs(y1 - y0) / 2)
                : Math.min(gap, Math.abs(y1 - y0) / 2);
          const [ty, h] = [Math.min(y0, y1), Math.abs(y1 - y0)];
          const at = `${slotted && x.type === "band" ? slots[p.slot] : xTicksLabel(p.slot)}`;
          const words = `${at}, ${s.name}: ${valueLabel(s, p.value)}`;
          marks.push(
            `<rect class="bar"${datum(s.name, at)} x="${n(x0)}" y="${n(ty)}" width="${n(thickness)}" height="${n(h)}" fill="${c.series(s.color)}"><title>${escapeXml(words)}</title></rect>`,
          );
          if (!s.mark.labels) continue;
          const word = valueLabel(s, p.value);
          if (s.mark.stack) {
            if (h >= 14 && textWidth(word, 10) + 4 <= thickness)
              labels.push(
                `<text x="${n(x0 + thickness / 2)}" y="${n(ty + h / 2)}" dy="0.32em" text-anchor="middle" font-size="10" fill="${onFill(s.color)}">${escapeXml(word)}</text>`,
              );
          } else {
            const under = p.value < 0;
            labels.push(
              `<text x="${n(x0 + thickness / 2)}" y="${n(under ? ty + h + 12 : ty - 5)}" text-anchor="middle" font-size="11" fill="${c.ink}"${halo}>${escapeXml(word)}</text>`,
            );
          }
        }
      }
    }
  }
  function xTicksLabel(slot: number): string {
    const key = slots[slot];
    if (key === undefined) return "";
    return x.type === "time"
      ? x.format
        ? strftime(Number(key), x.format.spec)
        : periodLabel(Number(key), x.period ?? "day", true)
      : key;
  }

  // Areas, then lines, then points, so dots sit on top.
  const runs = (s: Drawn): Point[][] => {
    const out: Point[][] = [];
    let run: Point[] = [];
    for (const p of s.points) {
      const prev = run.at(-1);
      // A missing slot is a gap, not a line drawn across it.
      if (prev && slotted && p.slot > prev.slot + 1) {
        out.push(run);
        run = [];
      }
      run.push(p);
    }
    if (run.length) out.push(run);
    return out;
  };
  const stackedArea = new Map<number, { up: number; down: number }>();
  for (const s of series.filter((d) => d.mark.type === "area")) {
    const fill = c.series(s.color);
    for (const run of runs(s)) {
      const tops: [number, number][] = [];
      const bases: [number, number][] = [];
      for (const p of run) {
        let from = 0;
        if (s.mark.stack) {
          const b = stackedArea.get(p.slot) ?? { up: 0, down: 0 };
          from = p.value >= 0 ? b.up : b.down;
          if (p.value >= 0) b.up += p.value;
          else b.down += p.value;
          stackedArea.set(p.slot, b);
        }
        tops.push([xOf(p), yScale.at(from + p.value)]);
        bases.push([xOf(p), s.mark.stack ? yScale.at(from) : zero]);
      }
      const path = [...tops, ...bases.toReversed()]
        .map(([px, py], i) => `${i ? "L" : "M"}${n(px)} ${n(py)}`)
        .join("");
      marks.push(
        `<path class="area" d="${path}Z" fill="${fill}" fill-opacity="${s.mark.stack ? 0.3 : 0.1}"/>`,
      );
      marks.push(line(tops, fill));
      if (s.mark.labels)
        for (const [i, p] of run.entries())
          labels.push(pointLabel(tops[i]?.[0] ?? 0, tops[i]?.[1] ?? 0, valueLabel(s, p.value)));
    }
  }
  function line(at: [number, number][], stroke: string): string {
    if (at.length === 1)
      return `<circle cx="${n(at[0]?.[0] ?? 0)}" cy="${n(at[0]?.[1] ?? 0)}" r="3" fill="${stroke}"/>`;
    const d = at.map(([px, py], i) => `${i ? "L" : "M"}${n(px)} ${n(py)}`).join("");
    return `<path class="line" d="${d}" fill="none" stroke="${stroke}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`;
  }
  function pointLabel(px: number, py: number, word: string): string {
    return `<text x="${n(px)}" y="${n(py - 8)}" text-anchor="middle" font-size="11" fill="${c.ink}"${halo}>${escapeXml(word)}</text>`;
  }
  for (const s of series.filter((d) => d.mark.type === "line")) {
    for (const run of runs(s)) {
      const at = run.map((p): [number, number] => [xOf(p), yScale.at(p.value)]);
      marks.push(line(at, c.series(s.color)));
      if (s.mark.labels)
        for (const [i, p] of run.entries())
          labels.push(pointLabel(at[i]?.[0] ?? 0, at[i]?.[1] ?? 0, valueLabel(s, p.value)));
    }
  }
  for (const s of series.filter((d) => d.mark.type === "point")) {
    for (const p of s.points) {
      const [px, py] = [xOf(p), yScale.at(p.value)];
      marks.push(
        `<circle class="point"${datum(s.name, xTicksLabel(p.slot))} cx="${n(px)}" cy="${n(py)}" r="4" fill="${c.series(s.color)}" stroke="${c.paper}" stroke-width="2"><title>${escapeXml(`${s.name}: ${valueLabel(s, p.value)}`)}</title></circle>`,
      );
      if (s.mark.labels) labels.push(pointLabel(px, py, valueLabel(s, p.value)));
    }
  }
  parts.push(`<g class="marks">${marks.join("")}</g>`, ...above, ...labels);

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" font-family="${font}">` +
    `<title>${escapeXml(title)}</title>${parts.join("")}</svg>`
  );
}
