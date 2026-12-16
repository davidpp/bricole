// Bun prints a request's headers, an Authorization header included, when a project's .env sets
// BUN_CONFIG_VERBOSE_FETCH; only quietFetch turns that off, so no other module calls fetch itself.
import { expect, test } from "bun:test";
import { readdir } from "node:fs/promises";

test("every request bricole sends goes through quietFetch", async () => {
  const sources = (await readdir(import.meta.dir)).filter(
    (name) => name.endsWith(".ts") && !name.endsWith(".test.ts") && name !== "quiet-fetch.ts",
  );
  const calls: string[] = [];
  for (const name of sources) {
    const lines = (await Bun.file(`${import.meta.dir}/${name}`).text()).split("\n");
    lines.forEach((line, index) => {
      // A Bun.serve handler named fetch is a method that receives requests, not one that sends.
      if (/(?<![\w.])fetch\s*\(/.test(line) && !/^\s*(async\s+)?fetch\s*\([^)]*\)\s*\{/.test(line))
        calls.push(`${name}:${index + 1}: ${line.trim()}`);
    });
  }
  expect(calls).toEqual([]);
});
