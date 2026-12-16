import { describe, expect, test } from "bun:test";
import {
  type ChartDefinition,
  type ChartSources,
  chartRows,
  checkChart,
  formatNumber,
  patchChart,
  renderChart,
} from "./chart";

const rows = [
  { week: "W1", signups: 240 },
  { week: "W2", signups: 310 },
  { week: "W3", signups: 280 },
];
const sources = {
  rows: { kind: "data", data: rows },
  targets: { kind: "data", data: [{ target: 300 }] },
};
const definition = {
  source: "rows",
  title: "Signups by week",
  axes: { x: [{ type: "band", column: "week" }], y: [{ title: "Signups" }] },
  marks: [{ type: "bar", y: "signups" }],
  annotations: [{ kind: "rule", axis: "y", value: "target", source: "targets" }],
};
const withMark = (mark: Record<string, unknown>) => ({ ...definition, marks: [mark] });

/** Well-formed enough: every opened tag closes, in order. */
function balanced(svg: string): boolean {
  const stack: string[] = [];
  for (const [, close, name, selfClosing] of svg.matchAll(/<(\/?)([a-zA-Z]+)[^>]*?(\/?)>/g)) {
    if (selfClosing) continue;
    if (!close) stack.push(name ?? "");
    else if (stack.pop() !== name) return false;
  }
  return stack.length === 0;
}

describe("checkChart", () => {
  test("accepts the decision's example and each grammar arm", () => {
    expect(checkChart(definition, sources)).toBeUndefined();
    const long = {
      rows: {
        kind: "data",
        data: [
          { month: "2026-01-01", plan: "Free", n: 10, share: 0.4 },
          { month: "2026-02-01", plan: "Pro", n: 12, share: 0.6 },
        ],
      },
      spans: { kind: "data", data: [{ from: "2026-01-01", to: "2026-02-01", why: "Promo" }] },
    };
    for (const mark of [
      {
        type: "bar",
        y: "n",
        stack: { by: "plan", title: "Plan" },
        labels: true,
        format: { kind: "number", spec: "~s" },
      },
      { type: "area", y: "n", stack: { by: "plan" } },
      { type: "line", y: "share", group: { by: "plan" }, format: { kind: "number", spec: ".0%" } },
      {
        type: "point",
        y: "n",
        title: "Accounts",
        format: { kind: "number", spec: ",d", prefix: "$" },
      },
    ])
      expect(
        checkChart(
          {
            source: "rows",
            note: "Fictional accounts.",
            axes: {
              x: [
                {
                  type: "time",
                  column: "month",
                  period: "month",
                  format: { kind: "time", spec: "%b %Y" },
                },
              ],
            },
            marks: [mark],
            annotations: [
              {
                kind: "span",
                axis: "x",
                range: ["from", "to"],
                source: "spans",
                labels: [{ kind: "column", column: "why" }],
              },
            ],
          },
          long,
        ),
      ).toBeUndefined();
    expect(
      checkChart(
        {
          source: "rows",
          axes: { x: [{ type: "log", column: "n" }], y: [{ type: "log" }] },
          marks: [{ type: "point", y: "share" }],
        },
        long,
      ),
    ).toBeUndefined();
  });

  test("refuses an unknown key by name, with the keys it takes", () => {
    expect(checkChart(withMark({ type: "bar", y: "signups", colour: "red" }), sources)).toBe(
      "definition.marks[0] has no key colour; its keys are type, y, group, stack, labels, format, title (colour follows the series, so split the mark with group).",
    );
    expect(checkChart({ ...definition, kind: "chart" }, sources)).toContain(
      "definition has no key kind",
    );
    expect(
      checkChart(
        { ...definition, axes: { x: [{ type: "band", column: "week", side: "before" }] } },
        sources,
      ),
    ).toContain("definition.axes.x[0] has no key side; its keys are type, column, title");
  });

  test("refuses what v1 leaves out, with the road to take", () => {
    expect(
      checkChart(
        { ...definition, axes: { ...definition.axes, y: [{ title: "A" }, { title: "B" }] } },
        sources,
      ),
    ).toContain("a second y axis is not in v1");
    expect(checkChart(withMark({ type: "tile", y: "week" }), sources)).toContain(
      "it is one of bar, line, area, point",
    );
    expect(checkChart({ ...definition, columns: [{ by: "week" }] }, sources)).toContain(
      "small multiples are not in v1",
    );
    expect(
      checkChart(
        { ...definition, annotations: [{ kind: "rule", axis: "y", value: 300 }] },
        sources,
      ),
    ).toContain("value names a column, not a number");
    expect(
      checkChart(withMark({ type: "bar", y: "signups", format: { kind: "currency" } }), sources),
    ).toContain('currency is {"kind": "number", "spec": ",d", "prefix": "$"}');
  });

  test("refuses sources the definition does not have, and columns the rows do not", () => {
    expect(checkChart({ ...definition, source: "other" }, sources)).toBe(
      "definition.source names other, which sources does not have; its sources are rows, targets.",
    );
    expect(
      checkChart(
        {
          ...definition,
          annotations: [{ kind: "rule", axis: "y", value: "target", source: "goals" }],
        },
        sources,
      ),
    ).toContain("definition.annotations[0].source names goals");
    expect(checkChart(withMark({ type: "bar", y: "signup" }), sources)).toBe(
      "definition.marks[0].y names signup, which no row of sources.rows has; its columns are week, signups.",
    );
    expect(checkChart(withMark({ type: "bar", y: "week" }), sources)).toContain(
      "which holds W1 in row 1 of sources.rows; that column holds numbers",
    );
  });

  test("refuses marks the axis cannot carry", () => {
    const time = { ...definition, axes: { x: [{ type: "time", column: "week" }] } };
    expect(checkChart(time, sources)).toContain("a bar over a time axis without a period");
    expect(
      checkChart(withMark({ type: "line", y: "signups", stack: { by: "week" } }), sources),
    ).toContain("stack is for bars and areas");
    expect(
      checkChart(
        withMark({ type: "bar", y: "signups", group: { by: "week" }, stack: { by: "week" } }),
        sources,
      ),
    ).toContain("not both");
  });

  test("never throws on garbage, and skips column checks for files", () => {
    for (const [d, s] of [
      [null, null],
      [definition, null],
      [42, sources],
      [definition, { rows: { kind: "data", data: [] } }],
      [{ ...definition, marks: "bar" }, sources],
      [{ ...definition, axes: { x: [null] } }, sources],
    ] as const)
      expect(typeof checkChart(d, s)).toBe("string");
    expect(
      checkChart(withMark({ type: "bar", y: "anything" }), {
        rows: { kind: "file", file: "f_1" },
        targets: sources.targets,
      }),
    ).toBeUndefined();
    expect(checkChart(definition, { ...sources, rows: { kind: "file", file: "a b" } })).toContain(
      "the file's id",
    );
  });

  test("refuses inherited names, log ends at or below 0, and too many annotation rows", () => {
    expect(checkChart({ ...definition, source: "constructor" }, sources)).toContain(
      "definition.source names constructor",
    );
    expect(checkChart(withMark({ type: "bar", y: "signups", constructor: 1 }), sources)).toBe(
      "definition.marks[0] has no key constructor; its keys are type, y, group, stack, labels, format, title.",
    );
    expect(
      checkChart(
        {
          ...definition,
          axes: { ...definition.axes, y: [{ type: "log", min: 0 }] },
          marks: [{ type: "line", y: "signups" }],
        },
        sources,
      ),
    ).toBe("definition.axes.y[0] is a log axis, so its min and max are above 0.");
    const nine = Array.from({ length: 9 }, (_, i) => ({ target: i }));
    expect(checkChart(definition, { ...sources, targets: { kind: "data", data: nine } })).toContain(
      "draws one rule per row of sources.targets, which holds 9; keep at most 8",
    );
  });

  test("hints follow the object, not the name alone", () => {
    expect(checkChart(withMark({ kind: "bar", y: "signups" }), sources)).toContain(
      "a mark says what it is with type",
    );
    expect(
      checkChart(definition, { ...sources, rows: { kind: "data", data: rows, columns: {} } }),
    ).toBe("sources.rows has no key columns; its keys are kind, data.");
  });

  test("refuses more series than the palette has", () => {
    const many = Array.from({ length: 7 }, (_, i) => ({ week: "W1", region: `R${i}`, signups: i }));
    expect(
      checkChart(withMark({ type: "bar", y: "signups", group: { by: "region" } }), {
        ...sources,
        rows: { kind: "data", data: many },
      }),
    ).toContain("draw 7 series; a chart draws at most 6");
  });
});

describe("patchChart", () => {
  const chart = { definition, sources };

  test("sets, appends and removes, leaving the input untouched", () => {
    const patched = patchChart(chart, [
      { path: "definition.title", value: "Signups, September" },
      { path: "definition.marks.0.labels", value: true },
      { path: "sources.rows.data.1.signups", value: 315 },
      { path: "sources.rows.data.3", value: { week: "W4", signups: 420 } },
      { path: "definition.annotations" },
    ]);
    if (typeof patched === "string") throw new Error(patched);
    const d = patched.definition as ChartDefinition;
    const s = patched.sources as ChartSources;
    expect(d.title).toBe("Signups, September");
    expect(d.marks[0]?.labels).toBe(true);
    expect(d.annotations).toBeUndefined();
    expect(s["rows"]?.kind === "data" && s["rows"].data.map((r) => r["signups"])).toEqual([
      240, 315, 280, 420,
    ]);
    expect(checkChart(patched.definition, patched.sources)).toBeUndefined();
    expect(definition.title).toBe("Signups by week");
    expect(rows).toHaveLength(3);
    expect(rows[1]?.signups).toBe(310);
  });

  test("refuses bad paths", () => {
    expect(patchChart(chart, [{ path: "caption", value: "x" }])).toBe(
      "patch[0].path caption starts with definition or sources.",
    );
    expect(patchChart(chart, [{ path: "definition.marks.4.y", value: "x" }])).toBe(
      "patch[0].path definition.marks.4.y goes through definition.marks.4, which the chart does not have.",
    );
    expect(patchChart(chart, [{ path: "sources.rows.data.9", value: {} }])).toContain(
      "reaches index 9 of a list of 3",
    );
    expect(patchChart(chart, [{ path: "definition.marks.y", value: "x" }])).toContain(
      "where a list takes an index",
    );
    expect(patchChart(chart, [{ path: "definition.__proto__.x", value: 1 }])).toContain(
      "reserved step",
    );
    expect(patchChart(chart, [{ path: "definition.title", value: "x", op: "set" }])).toContain(
      "has no key op",
    );
    expect(patchChart(chart, [])).toContain("a list of 1 to 32 changes");
    expect(patchChart(chart, [{ path: "definition.nothing" }])).toContain(
      "names nothing to remove",
    );
  });
});

describe("chartRows", () => {
  const fileSources: ChartSources = {
    rows: { kind: "file", file: "f_csv", columns: { week: "string" } },
    targets: { kind: "data", data: [{ target: 300 }] },
  };
  const def = definition as ChartDefinition;

  test("reads inline rows and annotation sources", () => {
    const read = chartRows(def, sources as ChartSources, () => undefined);
    expect(read).toEqual({ rows, cited: { rows, targets: [{ target: 300 }] } });
  });

  test("reads a CSV file through fileText, and checks its columns", () => {
    const files: Record<string, string> = { f_csv: "week,signups\r\nW1,240\nW2,310\n" };
    const read = chartRows(def, fileSources, (file) => files[file]);
    expect(read).toEqual({
      rows: [
        { week: "W1", signups: 240 },
        { week: "W2", signups: 310 },
      ],
      cited: {
        rows: [
          { week: "W1", signups: 240 },
          { week: "W2", signups: 310 },
        ],
        targets: [{ target: 300 }],
      },
    });
    expect(chartRows(def, fileSources, () => "week,count\nW1,3\n")).toEqual({
      problem:
        "definition.marks[0].y names signups, which no row of sources.rows has; its columns are week, count.",
    });
    expect(chartRows(def, fileSources, () => undefined)).toEqual({
      problem: "File f_csv is not uploaded yet; upload it, then cite the id the upload answers.",
    });
    expect(chartRows(def, fileSources, () => "week,signups\n")).toEqual({
      problem: "sources.rows: The CSV file has a header and no rows.",
    });
    expect(chartRows(def, fileSources, () => "")).toEqual({
      problem: "sources.rows: The CSV file is empty; its first line names the columns.",
    });
  });
});

describe("renderChart", () => {
  const def = definition as ChartDefinition;
  const cited = { targets: [{ target: 300 }] };

  test("draws a well-formed SVG with a rect per bar and the rule", () => {
    const svg = renderChart(def, rows, { colors: "css", cited });
    expect(
      svg.startsWith(
        '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360" viewBox="0 0 640 360" role="img"',
      ),
    ).toBe(true);
    expect(balanced(svg)).toBe(true);
    expect(svg.match(/<rect class="bar"/g)).toHaveLength(3);
    expect(svg).toContain("<title>Signups by week</title>");
    expect(svg).toContain("var(--chart-1, #257de0)");
    expect(svg).toContain('stroke-dasharray="4 3"');
    expect(svg).not.toContain("NaN");
    expect(renderChart(def, rows, { colors: "css", cited })).toBe(svg);
  });

  test("escapes text and paints plain hex for print", () => {
    const svg = renderChart({ ...def, title: "Signups <W1 & W2>", note: 'A "note"' }, rows, {
      colors: "print",
      cited,
    });
    expect(svg).toContain("<title>Signups &lt;W1 &amp; W2&gt;</title>");
    expect(svg).not.toContain("<W1");
    expect(svg).not.toContain("var(");
    expect(balanced(svg)).toBe(true);
  });

  test("groups, stacks, lines and a legend, never NaN on odd rows", () => {
    const long = [
      { m: "2026-01-01", plan: "Free", n: 10 },
      { m: "2026-01-01", plan: "Pro", n: null },
      { m: "2026-03-01", plan: "Free", n: 14 },
      { m: "2026-03-01", plan: "Pro", n: "x" },
    ] as unknown as typeof rows;
    for (const mark of [
      { type: "bar", y: "n", stack: { by: "plan" }, labels: true },
      { type: "bar", y: "n", group: { by: "plan" } },
      { type: "line", y: "n", group: { by: "plan" }, labels: true },
      { type: "area", y: "n", stack: { by: "plan" } },
      { type: "point", y: "n", group: { by: "plan" } },
    ] as const) {
      const svg = renderChart(
        {
          source: "rows",
          axes: { x: [{ type: "time", column: "m", period: "month" }] },
          marks: [mark],
        },
        long,
        { colors: "print" },
      );
      expect(balanced(svg)).toBe(true);
      expect(svg).not.toContain("NaN");
      expect(svg).toContain('class="legend"');
      expect(svg).toContain(">Feb<");
    }
    const empty = renderChart(def, [], { colors: "print" });
    expect(balanced(empty)).toBe(true);
    expect(empty).not.toContain("NaN");
    const flat = renderChart(
      {
        ...def,
        axes: { x: [{ type: "linear", column: "n" }] },
        marks: [{ type: "point", y: "n" }],
      },
      [{ n: 5 }],
      {
        colors: "print",
      },
    );
    expect(flat).not.toContain("NaN");
  });

  test("joins rows in any order into one line, and labels small log ticks", () => {
    const newestFirst = ["2026-04-01", "2026-03-01", "2026-02-01", "2026-01-01"].map((m, i) => ({
      m,
      n: 10 + i,
    }));
    const svg = renderChart(
      {
        source: "rows",
        axes: { x: [{ type: "time", column: "m", period: "month" }] },
        marks: [{ type: "line", y: "n" }],
      },
      newestFirst,
      { colors: "print" },
    );
    expect(svg.match(/<path class="line"/g)).toHaveLength(1);
    const small = [0.02, 0.05, 0.1, 0.3, 0.5].map((v, i) => ({ i, v }));
    const log = renderChart(
      {
        source: "rows",
        axes: { x: [{ type: "linear", column: "i" }], y: [{ type: "log" }] },
        marks: [{ type: "point", y: "v" }],
      },
      small,
      { colors: "print" },
    );
    expect(log).toContain(">0.01<");
    expect(log).toContain(">0.1<");
    expect(log).not.toContain("NaN");
  });

  test("formats numbers as the grammar says", () => {
    expect(formatNumber(1234.5)).toBe("1,234.5");
    expect(formatNumber(1234.5, { kind: "number", spec: ",d", prefix: "$" })).toBe("$1,235");
    expect(formatNumber(-1234.5, { kind: "number", spec: ",.2f", prefix: "$" })).toBe("-$1,234.50");
    expect(formatNumber(1234, { kind: "number", spec: "~s" })).toBe("1.23k");
    expect(formatNumber(1200, { kind: "number", spec: "~s" })).toBe("1.2k");
    expect(formatNumber(2_500_000, { kind: "number", spec: "~s" })).toBe("2.5M");
    expect(formatNumber(0.274, { kind: "number", spec: ".1%" })).toBe("27.4%");
    expect(formatNumber(0.05, { kind: "number", spec: "+.0%" })).toBe("+5%");
    expect(formatNumber(12, { kind: "number", spec: "d", suffix: " ms" })).toBe("12 ms");
  });
});
