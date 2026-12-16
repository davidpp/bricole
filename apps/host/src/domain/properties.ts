import {
  foldProperty,
  normalizeProperty,
  type PropertyDefinition,
  type PropertyChange,
} from "@bricole/protocol";

export function definitionConflict(
  previous: PropertyDefinition | undefined,
  next: PropertyDefinition,
  enabledOthers: number,
): string | undefined {
  if (previous && Boolean(previous.options) !== Boolean(next.options))
    return "Keep the key open or closed as originally defined.";
  if (previous?.cardinality === "many" && next.cardinality === "one")
    return "Cardinality may only widen to many.";
  if (previous?.options?.some((o) => !next.options?.some((n) => n.id === o.id)))
    return "Disable existing options instead of removing them.";
  if (!next.disabled && enabledOthers >= 50) return "Disable another key before enabling this one.";
}
export function changeValues(
  definition: PropertyDefinition,
  current: string[],
  change: PropertyChange,
): string[] | string {
  const add = change.add ?? [];
  const match = definition.options ? (value: string) => value : foldProperty;
  if (definition.cardinality === "one" && add.length > 1) return "Add at most one value.";
  const removed = new Set((change.remove ?? []).map(match));
  let values = current.filter((v) => !removed.has(match(v)));
  for (const input of add) {
    const value = definition.options ? input : normalizeProperty(input);
    if (values.some((v) => match(v) === match(value))) continue;
    if (definition.disabled) return "The key is disabled.";
    if (
      !value.length ||
      [...value].length > 100 ||
      (definition.options && !definition.options.some((o) => o.id === value && !o.disabled))
    )
      return "Value is out of bounds or not an enabled option.";
    if (definition.cardinality === "one") values = [];
    values.push(value);
  }
  return values.length > 20 ? "At most 20 values per key." : values;
}
