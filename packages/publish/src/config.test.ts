import { expect, test } from "bun:test";
import { join } from "node:path";
import { commandHelp } from "./args";
import { Binding } from "@bricole/protocol";
import { Config, installedSchema } from "./config";
import { schemaPath } from "./schema";

test("publish --help names each field of bricole.json on one line, with the schema's path", () => {
  const help = commandHelp("publish").split("\n");
  for (const [field, schema] of Object.entries(Config.shape)) {
    expect(schema.description).toBeString();
    expect(help.filter((line) => line.trimStart().startsWith(`${field} `))).toEqual([
      `  ${field.padEnd(12)} ${schema.description}`,
    ]);
  }
  expect(help.join("\n")).toContain(`"$schema": "${installedSchema}"`);
  expect(installedSchema.endsWith(`/schema/${schemaPath.split("/").at(-1)}`)).toBe(true);
  for (const line of help) expect(line.length).toBeLessThanOrEqual(100);
});

test("publish --help says what is sent and never writes bricole.json over an existing one", () => {
  const help = commandHelp("publish");
  expect(help).toContain("published and served");
  expect(help).not.toMatch(/>\s*\S*bricole\.json/);
  for (const binding of Binding.options)
    expect(Config.shape.bindings.description).toContain(binding);
});

type Schema = { properties?: Record<string, Schema>; items?: Schema; anyOf?: Schema[] };

/** Every field path a JSON Schema declares through properties and each anyOf branch, once each. */
const fieldPaths = (schema: Schema, prefix = ""): string[] => [
  ...new Set([
    ...Object.entries(schema.properties ?? {}).flatMap(([key, value]) => [
      prefix + key,
      ...fieldPaths(value.items ?? value, `${prefix}${key}${value.items ? "[]" : ""}.`),
    ]),
    ...(schema.anyOf ?? []).flatMap((branch) => fieldPaths(branch, prefix)),
  ]),
];

test("the manual's table of bricole.json fields names exactly the schema's fields", async () => {
  // Found by its file name: the manual's folder shares a template's name, which this package's
  // files may not spell.
  const repository = join(import.meta.dir, "../../..");
  const [found] = await Array.fromAsync(
    new Bun.Glob("sites/*/content/*/artifact-configuration.mdx").scan({ cwd: repository }),
  );
  expect(found).toBeString();
  const page = await Bun.file(join(repository, found ?? "")).text();
  const section = page.split("## Fields in bricole.json")[1]?.split("\n## ")[0] ?? "";
  const rows = [...section.matchAll(/^\|\s*`([^`]+)`\s*\|/gm)].map((match) => match[1]);
  expect(rows.toSorted()).toEqual(fieldPaths(await Bun.file(schemaPath).json()).toSorted());
});
