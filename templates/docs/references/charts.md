# Charts

A chart is rows plus a closed definition that the app draws (`src/doc/chart.ts`). It runs no code anyone wrote: the definition names columns and never computes, so aggregate the rows before you send them. The names follow Claude Docs' chart grammar. Any key the grammar does not have is refused (`chart_invalid`) by name, with the keys that object takes.

```json
{
  "type": "chart",
  "sources": {
    "rows": {
      "kind": "data",
      "data": [
        { "week": "W1", "signups": 240 },
        { "week": "W2", "signups": 310 }
      ]
    },
    "targets": { "kind": "data", "data": [{ "target": 300 }] }
  },
  "definition": {
    "source": "rows",
    "title": "Weekly signups",
    "note": "Fictional data.",
    "axes": { "x": [{ "type": "band", "column": "week" }], "y": [{ "title": "Signups" }] },
    "marks": [{ "type": "bar", "y": "signups", "labels": true }],
    "annotations": [{ "kind": "rule", "axis": "y", "value": "target", "source": "targets" }]
  },
  "caption": "Signups against the target"
}
```

## Sources

At most 8, by name. `definition.source` names the one the marks draw; an annotation may cite another.

- `{kind: "data", data: [row, …]}`: 1 to 5,000 rows inline. A row is flat: strings, numbers, booleans or null.
- `{kind: "file", file, columns?}`: a CSV uploaded with `upload_file`, its first line the column names, at most 5,000 rows, 100 columns and 250,000 cells. `columns` types a column as `string`, `number`, `date` or `bool`; otherwise a column whose every cell is a number is a number. Upload with `origin` so readers see where the data came from.

Anyone who can read the doc opens a chart's rows with **View data**.

## Definition

| Key           | Takes                                                                                                       |
| ------------- | ----------------------------------------------------------------------------------------------------------- |
| `source`      | a source's name                                                                                             |
| `title`       | at most 60 characters; `note` at most 300                                                                   |
| `axes.x`      | exactly one axis (below)                                                                                    |
| `axes.y`      | at most one: `{type?: "linear" \| "log", title?, format?, min?, max?}`                                      |
| `marks`       | 1 to 8: `{type: "bar" \| "line" \| "area" \| "point", y, group?, stack?, labels?, format?, title?}`         |
| `annotations` | at most 8: `rule` `{kind, axis, value, source?, labels?}` or `span` `{kind, axis, range, source?, labels?}` |

**x axis.** `{type: "band", column}` for categories; `{type: "time", column, period?, format?}` for ISO dates, `period` one of `day`, `week`, `month`, `quarter`, `year`, `format` `{kind: "time", spec}` in strftime (`%Y %y %m %d %e %b %B %a %H %M %q`); `{type: "linear" | "log", column, format?}` for numbers. Bars need a band axis or a time axis with a period.

**Series.** A mark's `y` names a number column. Long rows split into series with `group: {by: "region"}` (side by side) or `stack: {by: "plan"}` (stacked). At most 6 series; fold the rest into an Other row.

**Annotations.** `value` (a rule) or `range` (a span, two columns) names columns of the cited source; each of its rows draws one rule or span. To draw a fixed level, put it in a one-row source.

**Formats.** `{kind: "number", spec, prefix?, suffix?}` with spec `[+][,][.p][~](d|f|s|%)`: `,d` for 1,240, `.0%` for a ratio as a percent, `~s` for 1.2k, `prefix: "$"` for dollars.

Not in this release: tiles, stat tiles, sparkline tables, a second y axis, small multiples.

## Changing a chart

Send `set` on the chart's block with `attrs: {patch: [{path, value}, …]}` to change a value or a title without resending the definition: at most 32 changes, each path starting at `definition` or `sources`, dotted with list indexes, for example `definition.title` or `sources.rows.data.2.signups`. A change without `value` removes what the path names; an index equal to the list's length appends. The chart is checked whole after the patch, and live readers see it redrawn. Or send `definition` and `sources` whole with `set`.
