// `bun tools/shell-budget.ts` holds each shell entry under its gzip budget, read from the built
// Vite manifest after `vite build`. packages/shell/size-budget.json maps each entry's
// manifest key to its most gzip bytes.
//
// An entry's weight is what a page that links it loads before it runs: the entry's own file, every
// chunk it imports statically, transitively, and each of those chunks' stylesheets. A chunk shared
// by more than one of the three entries counts in full against each, because each page pays for it
// on its own: today the router and React, which the chrome and the library import and People loads
// lazily, only on its list. Lazy chunks (`dynamicImports`) are not counted; they load after the page
// runs. Each file is gzipped with node:zlib at level 9, which lands within 2% of `gzip -9`
// but not on it; the edge may serve another
// encoding.
//
// It fails when an entry is over budget, missing from the manifest or not an entry there, built
// without a budget, or budgeted with anything but a whole number of bytes.
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";

type Chunk = { file: string; isEntry?: boolean; imports?: string[]; css?: string[] };

const shell = new URL("../packages/shell/", import.meta.url);
const dist = new URL("dist/", shell);
const budgets: Record<string, unknown> = JSON.parse(
  readFileSync(new URL("size-budget.json", shell), "utf8"),
);
const manifest: Record<string, Chunk> = JSON.parse(
  readFileSync(new URL(".vite/manifest.json", dist), "utf8"),
);

const gzipped = (file: string) =>
  gzipSync(readFileSync(new URL(file, dist)), { level: 9 }).byteLength;

/** Every file a page linking `key` loads up front: its static import graph and their CSS. */
function filesOf(key: string, seen = new Set<string>(), files = new Set<string>()): Set<string> {
  if (seen.has(key)) return files;
  seen.add(key);
  const chunk = manifest[key];
  if (chunk === undefined) throw new Error(`the manifest has no ${key}`);
  files.add(chunk.file);
  for (const css of chunk.css ?? []) files.add(css);
  for (const imported of chunk.imports ?? []) filesOf(imported, seen, files);
  return files;
}

const failures: string[] = [];
for (const [key, chunk] of Object.entries(manifest))
  if (chunk.isEntry && !(key in budgets)) failures.push(`${key} is built but has no budget`);

for (const [key, budget] of Object.entries(budgets)) {
  if (typeof budget !== "number" || !Number.isSafeInteger(budget) || budget < 0) {
    failures.push(`${key}'s budget is ${JSON.stringify(budget)}, not a whole number of bytes`);
    continue;
  }
  if (manifest[key]?.isEntry !== true) {
    failures.push(`${key} has a budget but is not an entry in the manifest`);
    continue;
  }
  let total = 0;
  console.log(key);
  for (const file of filesOf(key)) {
    const size = gzipped(file);
    total += size;
    console.log(`  ${size.toString().padStart(7)}  ${file}`);
  }
  const verdict = total > budget ? "OVER" : "ok";
  console.log(`  ${total.toString().padStart(7)}  total, budget ${budget} (${verdict})`);
  if (total > budget) failures.push(`${key} is ${total} gzip bytes, over its budget of ${budget}`);
}

if (failures.length > 0) {
  for (const failure of failures) console.error(failure);
  console.error(
    "Shrink the entry, or set or raise its budget in packages/shell/size-budget.json on purpose.",
  );
  process.exit(1);
}
