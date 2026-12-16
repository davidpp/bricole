import { afterAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { firstDifference, readCatalog, render, staleness } from "./catalog";

// Fictional templates only.
const roots: string[] = [];
afterAll(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true });
});

async function tree(files: Record<string, unknown>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "catalog-test-"));
  roots.push(root);
  for (const [path, content] of Object.entries(files)) {
    await mkdir(join(root, path, ".."), { recursive: true });
    await Bun.write(
      join(root, path),
      typeof content === "string" ? content : JSON.stringify(content),
    );
  }
  return root;
}

const manifest = (name: string, extra: Record<string, unknown> = {}) => ({
  name,
  title: `A fictional ${name}`,
  version: "0.1.0",
  description: `A fictional ${name}.`,
  license: "MIT",
  tags: { kind: "app", primitive: [], use: [] },
  default: false,
  ...extra,
});
const template = (name: string, extra: Record<string, unknown> = {}) => ({
  [`templates/${name}/template.json`]: manifest(name, extra),
  [`templates/${name}/SKILL.md`]: "# Skill",
});

const tags = (facets: Record<string, unknown>) => ({
  tags: { kind: "app", primitive: [], use: [], ...facets },
});

describe("readCatalog", () => {
  test("lists every folder with a template.json, sorted by name, kind and bindings only where declared", async () => {
    const root = await tree({
      ...template("notes", { kind: "page", bindings: ["database"] }),
      ...template("meal-plan"),
      "templates/assets-only/readme.txt": "not a template",
    });
    expect(await readCatalog(root)).toEqual({
      problems: [],
      entries: [
        {
          name: "meal-plan",
          title: "A fictional meal-plan",
          description: "A fictional meal-plan.",
          path: "meal-plan",
          manifest: "meal-plan/template.json",
          skill: "meal-plan/SKILL.md",
          version: "0.1.0",
          license: "MIT",
          tags: { kind: "app", primitive: [], use: [] },
          default: false,
        },
        {
          name: "notes",
          kind: "page",
          title: "A fictional notes",
          description: "A fictional notes.",
          bindings: ["database"],
          path: "notes",
          manifest: "notes/template.json",
          skill: "notes/SKILL.md",
          version: "0.1.0",
          license: "MIT",
          tags: { kind: "app", primitive: [], use: [] },
          default: false,
        },
      ],
    });
  });

  test("each invalid field is named with its template", async () => {
    const root = await tree({
      ...template("meal-plan", {
        name: "meals",
        title: "",
        version: "1",
        license: "UNLICENSED",
        tags: ["app"],
        default: "yes",
      }),
      "templates/notes/template.json": manifest("notes", { tags: undefined }),
    });
    expect((await readCatalog(root)).problems).toEqual([
      'templates/meal-plan/template.json: name must be "meal-plan", its folder\'s name.',
      "templates/meal-plan/template.json: title must be a non-empty string.",
      "templates/meal-plan/template.json: version must be a semver version such as 0.1.0.",
      "templates/meal-plan/template.json: license must be one of MIT, Apache-2.0.",
      'templates/meal-plan/template.json: tags must be an object with "kind", "primitive" and "use".',
      "templates/meal-plan/template.json: default must be true or false.",
      'templates/notes/template.json: tags must be an object with "kind", "primitive" and "use".',
      "templates/notes: SKILL.md is missing or not a file inside the folder.",
    ]);
  });

  test("tags name exactly one kind and only known, distinct primitives and uses", async () => {
    const root = await tree({
      ...template("a-value", tags({ primitive: ["comments", "gizmo"], use: ["sales"] })),
      ...template("b-kinds", tags({ kind: ["app", "site"] })),
      ...template("c-no-kind", tags({ kind: undefined })),
      ...template("d-twice", tags({ use: ["design", "design"] })),
      ...template("e-extra", tags({ audience: ["teams"], primitive: "people" })),
      ...template("f-fine", tags({ kind: "site", primitive: ["public-site"], use: ["design"] })),
    });
    const kinds = "document, app, prototype, slides, site, example";
    const { entries, problems } = await readCatalog(root);
    expect(entries.map((e) => e.name)).toEqual(["f-fine"]);
    expect(problems).toEqual([
      'templates/a-value/template.json: tags primitive has "gizmo", not one of comments, element-comments, people, database, live, mcp-tools, server, public-site.',
      'templates/a-value/template.json: tags use has "sales", not one of engineering, design, operations, household.',
      `templates/b-kinds/template.json: tags kind must be exactly one of ${kinds}.`,
      `templates/c-no-kind/template.json: tags kind must be exactly one of ${kinds}.`,
      "templates/d-twice/template.json: tags use repeats a value.",
      'templates/e-extra/template.json: tags has "audience", which is not kind, primitive or use.',
      "templates/e-extra/template.json: tags primitive is not a list.",
    ]);
  });

  test("server, database, live and mcp-tools are listed exactly when bricole.json declares them", async () => {
    const declared = {
      entry: "index.html",
      server: { main: "server/index.js" },
      bindings: ["database", "live"],
      mcp: true,
    };
    const all = ["server", "database", "live", "mcp-tools", "comments"];
    const root = await tree({
      ...template("app-matches", tags({ primitive: all })),
      "templates/app-matches/bricole.json": declared,
      ...template("database-unbound", tags({ primitive: ["database", "people"] })),
      "templates/database-unbound/bricole.json": { entry: "index.html" },
      ...template("live-untagged", tags({ primitive: ["server", "database", "mcp-tools"] })),
      "templates/live-untagged/bricole.json": declared,
      ...template("no-config", tags({ primitive: ["mcp-tools"] })),
      ...template("broken-config", tags({ primitive: [] })),
      "templates/broken-config/bricole.json": "{ not json",
      ...template("server-undeclared", tags({ primitive: ["server"] })),
      "templates/server-undeclared/bricole.json": { entry: "index.html", bindings: [] },
      ...template("server-untagged", tags({ primitive: ["database", "live", "mcp-tools"] })),
      "templates/server-untagged/bricole.json": declared,
      ...template("symlinked-config", tags({ primitive: [] })),
      "outside/bricole.json": { entry: "index.html" },
    });
    await symlink(
      join(root, "outside/bricole.json"),
      join(root, "templates/symlinked-config/bricole.json"),
    );
    const { entries, problems } = await readCatalog(root);
    expect(entries.map((e) => e.name)).toEqual(["app-matches"]);
    expect(entries[0]?.tags).toEqual({ kind: "app", primitive: all, use: [] });
    expect(problems).toEqual([
      "templates/broken-config/bricole.json: is not a regular file holding a JSON object; a symlink is refused.",
      'templates/database-unbound/template.json: tags primitive lists "database", which bricole.json does not declare.',
      'templates/live-untagged/template.json: tags primitive must include "live", which bricole.json declares.',
      'templates/no-config/template.json: tags primitive lists "mcp-tools", which bricole.json does not declare.',
      'templates/server-undeclared/template.json: tags primitive lists "server", which bricole.json does not declare.',
      'templates/server-untagged/template.json: tags primitive must include "server", which bricole.json declares.',
      "templates/symlinked-config/bricole.json: is not a regular file holding a JSON object; a symlink is refused.",
    ]);
  });

  test("a folder create-bricole could not copy is refused: not kebab-case, or reserved", async () => {
    const root = await tree({
      ...template("My_App"),
      ...template("a--b"),
      ...template("a-"),
      ...template("list"),
      ...template("meal-plan"),
    });
    const { entries, problems } = await readCatalog(root);
    expect(entries.map((e) => e.name)).toEqual(["meal-plan"]);
    expect(problems).toEqual([
      "templates/My_App: the folder name must be lowercase kebab-case words.",
      "templates/a-: the folder name must be lowercase kebab-case words.",
      "templates/a--b: the folder name must be lowercase kebab-case words.",
      "templates/list: the name is reserved, create-bricole reads it as a command.",
    ]);
  });

  test("a template's tsconfig.base.json must match the root's, comment lines aside, and must be a readable file when present", async () => {
    const base = '{\n  // The root explains itself.\n  "compilerOptions": { "strict": true }\n}\n';
    const root = await tree({
      "tsconfig.base.json": base,
      ...template("meal-plan"),
      "templates/meal-plan/tsconfig.base.json": base.replace(
        "The root explains itself.",
        "A copy of the root's.",
      ),
      ...template("notes"),
      "templates/notes/tsconfig.base.json": base.replace("true", "false"),
      ...template("plain"),
    });
    await mkdir(join(root, "templates/plain/tsconfig.base.json"));
    expect((await readCatalog(root)).problems).toEqual([
      "templates/notes/tsconfig.base.json: differs from the repository's tsconfig.base.json beyond its comments; copy the root one again.",
      "templates/plain/tsconfig.base.json: is not a file that can be read.",
    ]);
  });

  test("a template's range for @bricole/sdk or @bricole/cli must accept the workspace package's version", async () => {
    const root = await tree({
      "packages/sdk/package.json": { name: "@bricole/sdk", version: "0.2.0" },
      "packages/publish/package.json": { name: "@bricole/cli", version: "0.2.0" },
      ...template("meal-plan"),
      "templates/meal-plan/package.json": {
        dependencies: { "@bricole/sdk": "^0.2.0" },
        devDependencies: { "@bricole/cli": "^0.1.0" },
      },
      ...template("notes"),
      "templates/notes/package.json": {
        dependencies: { "@bricole/sdk": "^0.1.0" },
        devDependencies: { "@bricole/cli": ">=0.1.0" },
      },
      ...template("plain"),
    });
    expect((await readCatalog(root)).problems).toEqual([
      'templates/meal-plan/package.json: devDependencies.@bricole/cli is "^0.1.0", which does not accept 0.2.0, the version in packages/publish/package.json.',
      'templates/notes/package.json: dependencies.@bricole/sdk is "^0.1.0", which does not accept 0.2.0, the version in packages/sdk/package.json.',
    ]);
  });

  test("a range for a workspace package whose version cannot be read fails instead of being skipped", async () => {
    const root = await tree({
      "packages/sdk/package.json": { name: "@bricole/sdk" },
      ...template("meal-plan"),
      "templates/meal-plan/package.json": {
        dependencies: { "@bricole/sdk": "^0.1.0" },
        devDependencies: { "@bricole/cli": "^0.1.0" },
      },
    });
    expect((await readCatalog(root)).problems).toEqual([
      "templates/meal-plan/package.json: dependencies.@bricole/sdk cannot be checked: packages/sdk/package.json is missing, unreadable or has no version.",
      "templates/meal-plan/package.json: devDependencies.@bricole/cli cannot be checked: packages/publish/package.json is missing, unreadable or has no version.",
    ]);
  });

  test("only a strict SemVer 2.0.0 version passes", async () => {
    const versions = [
      "1.2.3",
      "0.1.0-alpha.1+build.5",
      "01.2.3",
      "1.2.3-01",
      "1.2.3-alpha..1",
      "1.2",
    ];
    const root = await tree(
      Object.assign({}, ...versions.map((version, at) => template(`v${at}`, { version }))),
    );
    expect((await readCatalog(root)).problems).toEqual(
      [2, 3, 4, 5].map(
        (at) => `templates/v${at}/template.json: version must be a semver version such as 0.1.0.`,
      ),
    );
  });

  test("a template.json that is a folder or a dangling symlink fails instead of being skipped", async () => {
    const root = await tree({ "templates/notes/SKILL.md": "# Skill", ...template("meal-plan") });
    await mkdir(join(root, "templates/notes/template.json"));
    await mkdir(join(root, "templates/gone"));
    await symlink(join(root, "nowhere.json"), join(root, "templates/gone/template.json"));
    expect((await readCatalog(root)).problems).toEqual([
      "templates/gone: template.json is missing or not a file inside the folder.",
      "templates/notes: template.json is missing or not a file inside the folder.",
    ]);
  });

  test("a manifest or SKILL.md symlinked out of its folder is refused", async () => {
    const root = await tree({
      "outside/template.json": manifest("meal-plan"),
      "outside/SKILL.md": "# Elsewhere",
      "templates/notes/template.json": manifest("notes"),
    });
    await mkdir(join(root, "templates/meal-plan"), { recursive: true });
    await symlink(
      join(root, "outside/template.json"),
      join(root, "templates/meal-plan/template.json"),
    );
    await symlink(join(root, "outside/SKILL.md"), join(root, "templates/notes/SKILL.md"));
    expect((await readCatalog(root)).problems).toEqual([
      "templates/meal-plan: template.json is missing or not a file inside the folder.",
      "templates/notes: SKILL.md is missing or not a file inside the folder.",
    ]);
  });
});

describe("render", () => {
  test("formats the index as oxfmt would, so the committed file passes format:check", async () => {
    const root = await tree(
      template("notes", { tags: { use: ["design"], primitive: ["comments"], kind: "site" } }),
    );
    const out = await render(join(import.meta.dir, ".."), (await readCatalog(root)).entries);
    expect(out).toContain(
      '      "tags": { "kind": "site", "primitive": ["comments"], "use": ["design"] },\n',
    );
    expect(out.endsWith("}\n")).toBe(true);
  });
});

const encode = (text: string) => new TextEncoder().encode(text);
describe("staleness", () => {
  test("the generated bytes are fresh; a leading BOM or a changed line is stale", () => {
    expect(staleness(encode('{"a": 1}\n'), '{"a": 1}\n')).toBeUndefined();
    expect(staleness(encode('\uFEFF{"a": 1}\n'), '{"a": 1}\n')).toBe(
      'line 1: committed "\uFEFF{\\"a\\": 1}", generated "{\\"a\\": 1}"',
    );
    expect(staleness(new Uint8Array(), "{}\n")).toBe('line 1: committed "", generated "{}"');
  });
});

describe("firstDifference", () => {
  test("names the first line that differs", () => {
    expect(firstDifference("a\nb\nc", "a\nB\nc")).toBe('line 2: committed "b", generated "B"');
    expect(firstDifference("a", "a\nb")).toBe('line 2: committed "", generated "b"');
  });
});
