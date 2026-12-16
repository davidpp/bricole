import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findings, words } from "./principle";

// Codex's six cases that passed the first, substring-free version of the check,
// kept failing for good: a temporary tree whose host file names an app's nouns six ways.

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "bricole-principle-"));
  for (const [name, vocabulary] of [
    ["blank", []],
    ["brief", ["brief"]],
    ["docs", []],
    ["tracker", ["tracker", "chore", "chores", "household"]],
  ] as const) {
    await mkdir(join(root, "templates", name), { recursive: true });
    await writeFile(
      join(root, "templates", name, "template.json"),
      JSON.stringify({ name, vocabulary }),
    );
  }
  await mkdir(join(root, "apps/host/src/object/operations"), { recursive: true });
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

test("words split at case, underscores and hyphens, lowercased", () => {
  expect(words("renderBrief(TrackerRow, read_chores) CREATE TABLE chores")).toEqual([
    "render",
    "brief",
    "tracker",
    "row",
    "read",
    "chores",
    "create",
    "table",
    "chores",
  ]);
  expect(words("blockConcurrencyWhile HTMLParser data-block")).toEqual([
    "block",
    "concurrency",
    "while",
    "html",
    "parser",
    "data",
    "block",
  ]);
});

test("the six names Codex showed passing are found, each on its line", async () => {
  await writeFile(
    join(root, "apps/host/src/object/operations/plant.ts"),
    [
      "export const renderBrief = () => 1;",
      "type TrackerRow = { id: string };",
      "const blocks = [];",
      "// One household's list.",
      'sql.exec("CREATE TABLE chores (id TEXT PRIMARY KEY)");',
      'const tool = { name: "read_chores" };',
    ].join("\n"),
  );
  const found = await findings(root);
  expect(found.map(({ line, word }) => [line, word])).toEqual([
    [1, "brief"],
    [2, "tracker"],
    [3, "blocks"],
    [4, "household"],
    [5, "chores"],
    [6, "chores"],
  ]);
});

test("the manual URL passes while another URL and a bare docs word are scanned", async () => {
  const file = "apps/host/src/manual.ts";
  await writeFile(
    join(root, file),
    'const manual = "https://docs.bricole.app/docs/";\nfetch("https://example.org/brief");\n// docs\n',
  );
  expect(await findings(root)).toEqual([
    { file, line: 2, word: "brief" },
    { file, line: 3, word: "docs" },
  ]);
});

test("the browser URL and link target pass while app names on the same lines are scanned", async () => {
  const file = "apps/host/src/link.ts";
  await writeFile(
    join(root, file),
    [
      'page.URL === "about:blank"',
      '<a target="_blank">',
      'renderBlank("about:blank")',
      '<a href="/blank" target="_blank">',
      'const target = "_blank";',
    ].join("\n"),
  );
  expect(await findings(root)).toEqual([
    { file, line: 3, word: "blank" },
    { file, line: 4, word: "blank" },
    { file, line: 5, word: "blank" },
  ]);
});

test("generic words and the platform's own names pass", async () => {
  await writeFile(
    join(root, "apps/host/src/object/operations/clean.ts"),
    "void ctx.blockConcurrencyWhile(async () => document.title);\nconst rows = readRows(table);\n",
  );
  expect(await findings(root)).toEqual([]);
});

test("document phrases count only in the core; app words count in tools too", async () => {
  await mkdir(join(root, "tools"), { recursive: true });
  await writeFile(join(root, "tools/proof.ts"), "const blockId = 1; // the tracker\n");
  await writeFile(join(root, "apps/host/src/object/operations/x.ts"), "const blockId = 1;\n");
  expect((await findings(root)).map(({ file, word }) => [file, word])).toEqual([
    ["apps/host/src/object/operations/x.ts", "block id"],
    ["tools/proof.ts", "tracker"],
  ]);
});

test("only the creator's generated changelog may name templates", async () => {
  await mkdir(join(root, "packages/create/src"), { recursive: true });
  const checked = [
    "apps/host/CHANGELOG.md",
    "packages/create/GUIDE.md",
    "packages/create/package.json",
    "packages/create/src/CHANGELOG.md",
    "packages/create/src/cli.ts",
  ];
  for (const file of ["packages/create/CHANGELOG.md", ...checked])
    await writeFile(join(root, file), '"blank"\n');
  expect((await findings(root)).map(({ file }) => file).toSorted()).toEqual(checked);
});

test("a renderer declared by a core package.json is refused, @types included", async () => {
  await writeFile(
    join(root, "apps/host/package.json"),
    JSON.stringify(
      {
        dependencies: { hono: "^4", "mdast-util-from-markdown": "^2" },
        devDependencies: { "@types/hast": "^3" },
      },
      null,
      2,
    ),
  );
  // The names are words in a build input too, and the dependency check names each renderer.
  expect((await findings(root)).map(({ word }) => word)).toEqual([
    "mdast",
    "markdown",
    "hast",
    "mdast-util-from-markdown",
    "@types/hast",
  ]);
});

// Codex review of 62420e5, finding 3: build inputs and npm aliases are read too.
test("a core package's build inputs are scanned, not only its src", async () => {
  await mkdir(join(root, "packages/shell"), { recursive: true });
  await writeFile(join(root, "packages/shell/vite.config.ts"), "// builds the brief panel\n");
  await writeFile(join(root, "apps/host/wrangler.jsonc"), '{ "name": "tracker-host" }\n');
  expect((await findings(root)).map(({ file, word }) => [file, word])).toEqual([
    ["apps/host/wrangler.jsonc", "tracker"],
    ["packages/shell/vite.config.ts", "brief"],
  ]);
});

test("an npm alias to a renderer is refused by its target", async () => {
  await writeFile(
    join(root, "apps/host/package.json"),
    JSON.stringify(
      { dependencies: { text: "npm:marked@^14", safe: "npm:@types/hast@^3", hono: "^4" } },
      null,
      2,
    ),
  );
  expect((await findings(root)).map(({ word }) => word)).toEqual([
    "hast",
    "text → marked",
    "safe → @types/hast",
  ]);
});
