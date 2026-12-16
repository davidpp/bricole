// The terminal's tables for `bun run usage cost`. Reading and pricing are
// packages/protocol's cloudflare-usage.ts, which the host's Usage page shares.
import {
  anyRead,
  datasets,
  days,
  objectUnconfirmed,
  type CostRow,
  type Scope,
  type Span,
  type UseRow,
} from "@bricole/cloudflare-usage";

function amount(value: number | undefined): string {
  return value === undefined ? "not read" : String(Number(value.toPrecision(10)));
}

function money(value: number | undefined): string {
  return value === undefined ? "" : `${value < 0 ? "-" : ""}$${Math.abs(value).toFixed(6)}`;
}

export function renderCost(rows: readonly CostRow[], span: Span, scope: Scope): string {
  const { first, last } = days(span);
  const out: string[] = [
    `Cloudflare's GraphQL totals, UTC days ${first} to ${last}, script ${scope.script}, ${scope.namespaces.length === 0 ? "every Durable Object namespace on the account" : `namespaces ${scope.namespaces.join(", ")}`}, KV ${scope.kv}.`,
    "Dollars at overage rates, with the account's monthly allowances not subtracted.",
    "",
  ];
  const table = [
    ["price", "unit", "quantity", "$"],
    ...rows.map((row) => [row.price, row.unit, amount(row.quantity), money(row.usd)]),
  ];
  const widths = table[0]!.map((_, column) =>
    Math.max(...table.map((cells) => cells[column]!.length)),
  );
  for (const cells of table)
    out.push(
      cells
        .map((cell, column) =>
          column < 2 ? cell.padEnd(widths[column]!) : cell.padStart(widths[column]!),
        )
        .join("  ")
        .trimEnd(),
    );
  const notes = rows.filter((row) => row.note !== undefined);
  if (notes.length > 0) out.push("", ...notes.map((row) => `  ${row.price}: ${row.note}`));
  const readTotal = rows.reduce((sum, row) => sum + (row.usd ?? 0), 0);
  const unread = rows.filter((row) => row.quantity === undefined);
  out.push(
    "",
    !anyRead(rows)
      ? "Total: unavailable, no dataset was read."
      : unread.length > 0
        ? `Total: partial, ${money(readTotal)} over the rows read; ${unread.length} rows not read.`
        : `Total: ${money(readTotal)}.`,
    "",
    "Cloudflare's adaptive datasets are sampled estimates, extrapolated at a rate no one controls; only the invoice is ground truth, and it is per account.",
    "Fields no Cloudflare page shows, to confirm by introspection:",
    ...datasets.flatMap((dataset) =>
      dataset.unconfirmed.map((what) => `  ${dataset.name}: ${what}`),
    ),
  );
  return out.join("\n");
}

export function printable(text: string): string {
  return [...text]
    .map((char) => {
      const code = char.charCodeAt(0);
      const control =
        code < 0x20 || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029;
      return control ? `\\u${code.toString(16).padStart(4, "0")}` : char;
    })
    .join("");
}

function label(row: UseRow): string {
  switch (row.kind) {
    case "artifact":
      return `${printable(row.title ?? "")}${row.deleted ? " (deleted)" : ""}`.trim();
    case "unknown":
      return `${row.objects} objects no artifact maps to`;
    case "overhead":
      return `host overhead, ${row.objects} objects`;
  }
}

export function renderUse(
  rows: readonly UseRow[],
  span: Span,
  account: string,
  artifactNamespace: string,
  knownCount: number,
): string {
  const { first, last } = days(span);
  const artifacts = rows.filter((row) => row.kind === "artifact").length;
  const table = [
    [
      "artifact or namespace",
      "title",
      "requests",
      "CPU s",
      "GB-s",
      "rows read",
      "rows written",
      "$",
    ],
    ...rows.map((row) => [
      row.id,
      label(row),
      amount(row.use.requests),
      amount(row.use.cpuMs / 1000),
      amount(row.use.duration),
      amount(row.use.rowsRead),
      amount(row.use.rowsWritten),
      money(row.usd),
    ]),
  ];
  const widths = table[0]!.map((_, column) =>
    Math.max(...table.map((cells) => cells[column]!.length)),
  );
  const out = [
    `Cloudflare's per-object Durable Object totals, UTC days ${first} to ${last}, account ${account}, artifact namespace ${artifactNamespace}.`,
    "Dollars for requests, duration and rows at overage rates, with the account's monthly allowances not subtracted.",
    "",
    ...table.map((cells) =>
      cells
        .map((cell, column) =>
          column < 2 ? cell.padEnd(widths[column]!) : cell.padStart(widths[column]!),
        )
        .join("  ")
        .trimEnd(),
    ),
    "",
    `Total: ${money(rows.reduce((sum, row) => sum + row.usd, 0))}.`,
    "",
    `${artifacts} of the host's ${knownCount} artifacts used their object in the span.`,
    "Requests take hibernated WebSocket messages at 20:1 by invocation type, as billed.",
    "CPU is shown, not priced: Durable Objects bill duration, not CPU time.",
    "Storage is not per object: the default table prices it per namespace. Worker, KV and Dynamic Worker figures are there too.",
    "Cloudflare's adaptive datasets are sampled estimates; only the invoice is ground truth, and it is per account.",
    "Not yet confirmed by a live answer:",
    ...objectUnconfirmed.map((what) => `  ${what}`),
  ];
  return out.join("\n");
}
