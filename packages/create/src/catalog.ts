// The official catalog, templates/index.json, read on its own terms: this CLI imports no Bricole
// package, so the entry shape is checked here by hand.

/** One template the index lists. Paths are relative to templates/. */
export type Entry = {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly path: string;
  readonly manifest: string;
  readonly skill: string;
  readonly kind?: string;
  readonly bindings?: readonly string[];
  readonly tags: Tags;
  readonly default: boolean;
  readonly license: string;
  readonly version: string;
};

/**
 * What a template is, which platform primitives it uses, and for what. Only the shape is checked
 * here: templates/catalog.ts holds the closed vocabularies, and a value added there must not make
 * an older copy of this CLI refuse the index.
 */
export type Tags = {
  readonly kind: string;
  readonly primitive: readonly string[];
  readonly use: readonly string[];
};

const required = [
  "name",
  "title",
  "description",
  "path",
  "manifest",
  "skill",
  "license",
  "version",
] as const;
// Not every entry has a kind or bindings.
const optionalText = ["kind"] as const;
const optionalLists = ["bindings"] as const;

/**
 * A template's name and folder: lowercase kebab-case words, safe as a path and as a folder name.
 * The same rule as `kebab` in templates/catalog.ts, so whatever passes the catalog check can be
 * copied. This package imports nothing, so the two copies are kept in step by hand.
 */
export const segment = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** A file named `<folder>/…` whose every further segment is a plain name, never `.` or `..`. */
function inFolder(folder: string, file: string): boolean {
  const [first, ...rest] = file.split("/");
  return (
    first === folder &&
    rest.length > 0 &&
    rest.every((part) => /^[\w.-]+$/.test(part) && !/^\.\.?$/.test(part))
  );
}

const isText = (value: unknown): value is string => typeof value === "string" && value !== "";
const isTextList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

function entry(raw: unknown, index: number): Entry {
  const at = `templates/index.json entry ${index + 1}`;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw))
    throw new Error(`${at} is not an object.`);
  const fields: Record<string, unknown> = { ...raw };
  for (const key of required) if (!isText(fields[key])) throw new Error(`${at} has no ${key}.`);
  for (const key of optionalText)
    if (fields[key] !== undefined && !isText(fields[key]))
      throw new Error(`${at}: ${key} is not a string.`);
  for (const key of optionalLists)
    if (fields[key] !== undefined && !isTextList(fields[key]))
      throw new Error(`${at}: ${key} is not a list of strings.`);
  if (typeof fields["default"] !== "boolean")
    throw new Error(`${at}: default is not true or false.`);
  const tags = fields["tags"];
  if (
    typeof tags !== "object" ||
    tags === null ||
    !("kind" in tags && isText(tags.kind)) ||
    !("primitive" in tags && isTextList(tags.primitive)) ||
    !("use" in tags && isTextList(tags.use))
  )
    throw new Error(`${at}: tags is not a kind with lists of primitives and uses.`);
  for (const key of ["name", "path"] as const)
    if (!segment.test(String(fields[key])))
      throw new Error(`${at}: ${key} ${JSON.stringify(fields[key])} is not one lowercase name.`);
  for (const key of ["manifest", "skill"] as const)
    if (!inFolder(String(fields["path"]), String(fields[key])))
      throw new Error(`${at}: ${key} is not inside its folder.`);
  return fields as Entry;
}

/** The index's entries, defaults first and otherwise in the index's order. */
export function parseIndex(json: unknown): Entry[] {
  const templates =
    typeof json === "object" && json !== null && "templates" in json ? json.templates : undefined;
  if (!Array.isArray(templates)) throw new Error("templates/index.json has no templates list.");
  const entries = templates.map(entry);
  const names = new Set<string>();
  for (const { name } of entries) {
    if (names.has(name)) throw new Error(`templates/index.json lists ${name} twice.`);
    names.add(name);
  }
  return [...entries.filter((e) => e.default), ...entries.filter((e) => !e.default)];
}

/** The description's first sentence: what the template is, for a list a person scans. */
export function firstSentence(description: string): string {
  const end = /[.!?](?=\s|$)/.exec(description);
  return end === null ? description : description.slice(0, end.index + 1);
}

/** `text` cut to `width` columns with an ellipsis, when it would overflow. */
function fit(text: string, width: number): string {
  if (Bun.stringWidth(text) <= width) return text;
  if (width < 1) return "";
  let prefix = "";
  let columns = 1; // Reserve the ellipsis.
  for (const { segment: grapheme } of new Intl.Segmenter().segment(text)) {
    columns += Bun.stringWidth(grapheme);
    if (columns > width) break;
    prefix += grapheme;
  }
  return prefix.trimEnd() + "…";
}

/**
 * One line per entry: name, title and the description's first sentence, cut to `width` on a
 * terminal so a long description cannot wrap the table.
 */
export function describe(entries: readonly Entry[], width = 100): string {
  const names = Math.max(0, ...entries.map((e) => e.name.length));
  const titles = Math.max(0, ...entries.map((e) => e.title.length));
  return entries
    .map((e) =>
      fit(
        `${e.name.padEnd(names)}  ${e.title.padEnd(titles)}  ${firstSentence(e.description)}`,
        width,
      ),
    )
    .join("\n");
}
