import { expect, test } from "bun:test";
import { describe, firstSentence, parseIndex } from "./catalog";
import { nearest } from "./typed.generated";

const entry = (name: string, extra: Record<string, unknown> = {}) => ({
  name,
  title: `The ${name}`,
  description: "A fictional template.",
  path: name,
  manifest: `${name}/template.json`,
  skill: `${name}/SKILL.md`,
  version: "0.1.0",
  license: "MIT",
  tags: { kind: "app", primitive: ["database"], use: ["operations"] },
  default: false,
  ...extra,
});

test("defaults come first; the rest keep the index's order", () => {
  const entries = parseIndex({
    templates: [
      entry("alpha"),
      entry("beta", { default: true }),
      entry("gamma", { default: false }),
    ],
  });
  expect(entries.map((e) => e.name)).toEqual(["beta", "alpha", "gamma"]);
});

test("every entry carries tags as three facets, default, license and version", () => {
  expect(parseIndex({ templates: [entry("alpha")] })).toHaveLength(1);
  for (const key of ["tags", "default", "license", "version"])
    expect(() => parseIndex({ templates: [entry("alpha", { [key]: undefined })] })).toThrow(key);
  for (const tags of [
    ["app", "database"],
    { kind: ["app"], primitive: [], use: [] },
    { kind: "app", primitive: "database", use: [] },
    { kind: "app", primitive: [] },
  ])
    expect(() => parseIndex({ templates: [entry("alpha", { tags })] })).toThrow(
      "tags is not a kind with lists of primitives and uses",
    );
  expect(() => parseIndex({ templates: [entry("alpha", { default: "yes" })] })).toThrow("default");
});

test("an entry that could point outside templates/ is refused", () => {
  expect(() => parseIndex({ templates: [entry("alpha", { path: "../alpha" })] })).toThrow(
    "one lowercase name",
  );
  expect(() =>
    parseIndex({ templates: [entry("alpha", { manifest: "beta/template.json" })] }),
  ).toThrow("not inside its folder");
  for (const skill of ["alpha/../../outside.json", "alpha/./SKILL.md", "alpha/", "alpha//SKILL.md"])
    expect(() => parseIndex({ templates: [entry("alpha", { skill })] })).toThrow(
      "not inside its folder",
    );
  expect(() => parseIndex({ templates: [entry("alpha", { name: "../alpha" })] })).toThrow(
    "one lowercase name",
  );
  expect(() => parseIndex({ templates: [entry("alpha"), entry("alpha")] })).toThrow("twice");
  expect(() => parseIndex({ templates: [{ name: "alpha" }] })).toThrow("has no title");
});

test("the listing shows name, title and the description's first sentence, cut to a width", () => {
  const entries = parseIndex({
    templates: [
      entry("alpha", { description: "A fictional page. It has more to say." }),
      entry("beta", { default: true, description: "A ledger: owners, statuses and notes." }),
    ],
  });
  expect(describe(entries)).toBe(
    "beta   The beta   A ledger: owners, statuses and notes.\n" +
      "alpha  The alpha  A fictional page.",
  );
  expect(describe(entries, 30).split("\n")).toEqual([
    "beta   The beta   A ledger: o…",
    "alpha  The alpha  A fictional…",
  ]);
});

test("a first sentence ends at its full stop, not at one inside a file name", () => {
  expect(firstSentence("Edit notes.md, then build. Then publish.")).toBe(
    "Edit notes.md, then build.",
  );
  expect(firstSentence("No full stop at all")).toBe("No full stop at all");
});

test("a typo suggests the nearest name, a swap of two letters included; a stranger suggests none", () => {
  const names = ["alpha", "beta", "meal-plan"];
  expect(nearest("aplha", names)).toBe("alpha");
  expect(nearest("bet", names)).toBe("beta");
  expect(nearest("meal-plna", names)).toBe("meal-plan");
  expect(nearest("zzz", names)).toBeUndefined();
  expect(nearest("--tempalte", ["--template", "--list"])).toBe("--template");
});

test("a name the catalog check would refuse is refused here too; list and help are plain names", () => {
  for (const name of ["My_App", "a--b", "a-", "-a"])
    expect(() => parseIndex({ templates: [entry(name)] })).toThrow("is not one lowercase name");
  for (const name of ["meal-plan", "list", "help"])
    expect(parseIndex({ templates: [entry(name)] })).toHaveLength(1);
});
