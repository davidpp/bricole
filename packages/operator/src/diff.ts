// `check --diff`: the key-by-key difference between a current Wrangler file and a generated one.
// Objects are walked key by key; arrays compare whole, since their order matters
// to Wrangler (routes, migration tags).
import { resolve } from "node:path";
import { mapPaths, type Wrangler } from "./generate";

export type Difference = {
  readonly path: string;
  readonly current: unknown;
  readonly generated: unknown;
};

const isObject = (value: unknown): value is Wrangler =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function walk(path: string, current: unknown, generated: unknown, out: Difference[]): void {
  if (isObject(current) && isObject(generated)) {
    const keys = [...new Set([...Object.keys(current), ...Object.keys(generated)])].toSorted();
    for (const key of keys) walk(`${path}.${key}`, current[key], generated[key], out);
  } else if (JSON.stringify(current) !== JSON.stringify(generated))
    out.push({ path, current, generated });
}

/**
 * The differences, after resolving each side's paths against its own folder: a generated file in
 * `.bricole-operator/` names the same entry point as `../src/worker.ts` that the current one names as
 * `src/worker.ts`, and that is no difference.
 */
export function diff(
  current: Wrangler,
  currentDir: string,
  generated: Wrangler,
  generatedDir: string,
): Difference[] {
  const out: Difference[] = [];
  walk(
    "",
    mapPaths(current, (path) => resolve(currentDir, path)),
    mapPaths(generated, (path) => resolve(generatedDir, path)),
    out,
  );
  return out;
}

const show = (value: unknown) => (value === undefined ? "(absent)" : JSON.stringify(value));

export function formatDiff(differences: readonly Difference[]): string {
  if (differences.length === 0) return "  No difference.";
  return differences
    .map(
      (d) => `  ${d.path}\n    current:   ${show(d.current)}\n    generated: ${show(d.generated)}`,
    )
    .join("\n");
}
