import { expect, test } from "bun:test";
import { diff, formatDiff } from "./diff";

test("paths compare after resolving each against its own folder; other keys compare by value", () => {
  const current = { main: "src/worker.ts", vars: { A: "1", B: "2" }, routes: [{ pattern: "a" }] };
  const generated = {
    main: "../src/worker.ts",
    vars: { A: "1", C: "" },
    routes: [{ pattern: "a" }],
  };
  expect(diff(current, "/r/apps/host", generated, "/r/apps/host/.deploy")).toEqual([
    { path: ".vars.B", current: "2", generated: undefined },
    { path: ".vars.C", current: undefined, generated: "" },
  ]);
});

test("arrays compare whole, and D1's default migrations folder equals the one written out", () => {
  const current = {
    d1_databases: [{ binding: "DB" }],
    routes: [{ pattern: "a" }, { pattern: "b" }],
  };
  const generated = {
    d1_databases: [{ binding: "DB", migrations_dir: "../migrations" }],
    routes: [{ pattern: "b" }, { pattern: "a" }],
  };
  expect(diff(current, "/r/id", generated, "/r/id/.deploy").map((d) => d.path)).toEqual([
    ".routes",
  ]);
  expect(formatDiff([])).toBe("  No difference.");
  expect(formatDiff([{ path: ".x", current: undefined, generated: 1 }])).toBe(
    "  .x\n    current:   (absent)\n    generated: 1",
  );
});
