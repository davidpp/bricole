import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// The platform applies migrations in bricole.json's order and never reads drizzle-kit's journal,
// so the two must agree: every generated file listed, in generation order, and nothing else.
const root = join(import.meta.dir, "..");
const read = (path: string) => JSON.parse(readFileSync(join(root, path), "utf8"));

test("bricole.json lists drizzle-kit's SQL in the journal's order", () => {
  const journal: { entries: { idx: number; tag: string }[] } = read("drizzle/meta/_journal.json");
  const generated = journal.entries
    .toSorted((a, b) => a.idx - b.idx)
    .map((entry) => `drizzle/${entry.tag}.sql`);
  expect(read("bricole.json").migrations).toEqual(generated);
});

test("no migration carries a transaction or rebuilds a table", () => {
  for (const path of read("bricole.json").migrations as string[]) {
    const sql = readFileSync(join(root, path), "utf8");
    // The platform owns the transaction.
    expect(sql).not.toMatch(/\b(BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE)\b/i);
    // drizzle-kit's rebuild copies into __new_<table>; REFERENCE.md says to write that change as
    // expand and contract instead.
    expect(sql).not.toMatch(/__new_/);
  }
});
