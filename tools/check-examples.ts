import { $ } from "bun";

const examples = Array.from(
  new Bun.Glob("packages/operator/bricole*.example.jsonc").scanSync(),
).toSorted();
if (!examples.length) throw new Error("No operator examples found");
for (const file of examples) await $`bun run operator check --config ${file}`;
