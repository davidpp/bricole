import { z } from "zod";
import { Text } from "./primitives";

export const PropertyKey = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/);
export type PropertyKey = z.infer<typeof PropertyKey>;
const display = {
  name: Text.pipe(z.string().min(1).max(60)),
  description: Text.pipe(z.string().max(500)).optional(),
  disabled: z.boolean().optional(),
};
export const PropertyDefinition = z
  .object({
    key: PropertyKey,
    ...display,
    cardinality: z.enum(["one", "many"]),
    options: z
      .array(z.object({ id: PropertyKey, ...display }))
      .max(100)
      .optional(),
    setBy: z.enum(["properties.write", "grants.manage"]).default("properties.write"),
  })
  .refine(
    (d) => !d.options || new Set(d.options.map((o) => o.id)).size === d.options.length,
    "Option IDs must be unique",
  );
export type PropertyDefinition = z.infer<typeof PropertyDefinition>;
export const ArtifactProperties = z.record(PropertyKey, z.array(z.string()));
export type ArtifactProperties = z.infer<typeof ArtifactProperties>;
export const maxPropertyFilters = 20;
export type ParsedFilter =
  | { readonly key: string; readonly match: "has" }
  | { readonly key: string; readonly match: "missing" }
  | { readonly key: string; readonly match: "value"; readonly value: string };

export function parsePropertyFilter(text: string): ParsedFilter | undefined {
  const missing = text.startsWith("!");
  const split = text.indexOf("=");
  const key = missing ? text.slice(1) : split < 0 ? text : text.slice(0, split);
  if (!PropertyKey.safeParse(key).success) return undefined;
  if (missing) return { key, match: "missing" };
  if (split < 0) return { key, match: "has" };
  const value = text.slice(split + 1);
  if (!value.trim() || /[\r\n\u2028\u2029]/u.test(value)) return undefined;
  return { key, match: "value", value: value.trim() };
}

export const PropertyFilter = z
  .string()
  .regex(/^(?:![a-z][a-z0-9-]{0,39}|[a-z][a-z0-9-]{0,39}(?:=.+)?)$/u)
  .refine((text) => parsePropertyFilter(text) !== undefined, "Expected key, !key or key=value");
/** At most `maxPropertyFilters` filters, as a listing takes them. */
export const PropertyFilters = z.array(PropertyFilter).max(maxPropertyFilters);

/**
 * `filters` as one canonical list: each value folded as matching folds it, sorted and deduplicated,
 * so two lists that filter alike compare equal. A listing scope is stored, shown and compared in
 * this form, as JSON. Throws on a filter `parsePropertyFilter` refuses.
 */
export function canonicalListingScope(filters: readonly string[]): string[] {
  const canonical = filters.map((text) => {
    const parsed = parsePropertyFilter(text);
    if (parsed === undefined) throw new Error("Invalid property filter");
    if (parsed.match === "missing") return `!${parsed.key}`;
    return parsed.match === "has" ? parsed.key : `${parsed.key}=${foldProperty(parsed.value)}`;
  });
  return [...new Set(canonical)].toSorted();
}

/** Whether two scopes in `canonicalListingScope`'s form are the same filters. */
export function sameListingScope(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((filter, index) => filter === b[index]);
}

export const PropertyList = z.object({
  definitions: z.array(PropertyDefinition),
  valuesInUse: ArtifactProperties,
});
export type PropertyList = z.infer<typeof PropertyList>;

type NamedOption = {
  readonly id: string;
  readonly name: string;
  readonly disabled?: boolean | undefined;
};
type OptionDefinition = { readonly options?: readonly NamedOption[] | undefined };

export function valueName(definition: OptionDefinition | undefined, value: string): string {
  return definition?.options?.find((option) => option.id === value)?.name ?? value;
}

export function unnamed(definition: OptionDefinition | undefined, value: string): boolean {
  return (
    definition === undefined ||
    (definition.options !== undefined && !definition.options.some((option) => option.id === value))
  );
}

export function propertyChoices<T extends NamedOption>(
  definition: { readonly options?: readonly T[] | undefined },
  values: readonly string[],
): readonly T[] | undefined {
  return definition.options?.filter(
    (option) => option.disabled !== true && !values.includes(option.id),
  );
}

export function propertySuggestions(inUse: readonly string[], values: readonly string[]): string[] {
  const held = new Set(values.map(foldProperty));
  return inUse.filter((value) => !held.has(foldProperty(value)));
}
export const PropertyChange = z.object({
  add: z.array(Text).max(20).optional(),
  remove: z.array(Text).max(20).optional(),
});
export type PropertyChange = z.infer<typeof PropertyChange>;
export function normalizeProperty(value: string): string {
  return value.normalize("NFC").trim().replace(/\s+/gu, " ");
}
export function foldProperty(value: string): string {
  return normalizeProperty(value).toLowerCase().normalize("NFC");
}
