// `bun tools/design-system.ts` writes DESIGN.md's token groups (colors, rounded, spacing) from
// apps/host/src/edge/shell/ui/tokens.css; `--check` fails when they are stale, when a `{group.key}`
// reference in the front matter names no entry, or when the CSS lint's findings differ from
// config/css-allowlist.json. The allowlist counts today's exceptions per file and rule
// and may only shrink: a new finding fails, so does a fixed one until its count comes down, and so
// does an allowlist that grew since the merge base with origin/main.
import stylelint from "stylelint";

const root = new URL("../", import.meta.url);
const designFile = new URL("DESIGN.md", root);
const tokensFile = new URL("apps/host/src/edge/shell/ui/tokens.css", root);
const allowlistFile = new URL("config/css-allowlist.json", root);
const check = process.argv.includes("--check");

/** The token groups DESIGN.md's front matter carries, in tokens.css's own names. */
function tokenGroups(css: string): Record<"colors" | "rounded" | "spacing", [string, string][]> {
  const rootBlock = css.slice(css.indexOf(":root {"), css.indexOf("}", css.indexOf(":root {")));
  const declared = [...rootBlock.matchAll(/--bricole-([a-z0-9-]+):\s*([^;]+);/g)].map(
    (m) => [m[1]!, m[2]!.trim()] as [string, string],
  );
  const dark = new Map(
    [...css.matchAll(/--bricole-([a-z0-9-]+):\s*light-dark\([^,]+,\s*(#[0-9a-f]{3,8})\)/g)].map(
      (m) => [m[1]!, m[2]!] as [string, string],
    ),
  );
  const colors = declared.filter(([, value]) => /^#[0-9a-f]{3,8}$/.test(value));
  return {
    colors: [
      ...colors,
      ...colors.flatMap(([name]): [string, string][] => {
        const value = dark.get(name);
        return value === undefined ? [] : [[`dark-${name}`, value]];
      }),
      ...[...dark]
        .filter(([name]) => !colors.some(([light]) => light === name))
        .map(([name, value]): [string, string] => [`dark-${name}`, value]),
    ],
    rounded: declared.filter(
      ([name, value]) => (name.startsWith("radius") || name === "pill") && /^\d+px$/.test(value),
    ),
    spacing: declared.filter(
      ([name, value]) =>
        /^(space-\d|gutter|container|measure|bar-height|edge)$/.test(name) &&
        /^[\d.]+rem$/.test(value),
    ),
  };
}

function frontMatter(design: string, css: string): string {
  const end = design.indexOf("\n---\n", 4);
  const lines = design.slice(4, end).split("\n");
  const groups = tokenGroups(css);
  const block = (key: keyof typeof groups) => [
    `${key}:`,
    ...groups[key].map(([name, value]) => `  ${name}: "${value}"`),
  ];
  const out: string[] = [];
  const written = new Set<string>();
  for (let i = 0; i < lines.length; i++) {
    const key = lines[i]!.match(/^([a-z]+):$/)?.[1];
    if (key === "colors" || key === "rounded" || key === "spacing") {
      out.push(...block(key));
      written.add(key);
      while (i + 1 < lines.length && /^\s/.test(lines[i + 1]!)) i++;
    } else out.push(lines[i]!);
  }
  // A managed group the front matter lost is written back, after the others, so --check sees it.
  for (const key of ["colors", "rounded", "spacing"] as const)
    if (!written.has(key)) out.push(...block(key));
  return `---\n${out.join("\n")}${design.slice(end)}`;
}

/** `{group.key}` references in the front matter that name no entry. */
function brokenReferences(design: string): string[] {
  const matter = design.slice(4, design.indexOf("\n---\n", 4));
  const entries = new Set<string>();
  let group = "";
  for (const line of matter.split("\n")) {
    const top = line.match(/^([a-z]+):/)?.[1];
    if (top !== undefined) group = top;
    const entry = line.match(/^ {2}([a-z0-9-]+):/)?.[1];
    if (entry !== undefined) entries.add(`${group}.${entry}`);
  }
  return [...matter.matchAll(/\{([a-z]+\.[a-z0-9-]+)\}/g)]
    .map((m) => m[1]!)
    .filter((ref) => !entries.has(ref));
}

type Counts = Record<string, Record<string, number>>;

async function lintCounts(): Promise<Counts> {
  const result = await stylelint.lint({
    files: ["apps/host/src/edge/shell/**/*.css", "packages/shell/src/**/*.css"],
    configFile: new URL("config/stylelint.config.mjs", root).pathname,
    cwd: root.pathname,
  });
  const counts: Counts = {};
  for (const file of result.results.toSorted((a, b) =>
    (a.source ?? "").localeCompare(b.source ?? ""),
  ))
    for (const warning of file.warnings) {
      const path = (file.source ?? "").slice(root.pathname.length);
      const rules = (counts[path] ??= {});
      rules[warning.rule] = (rules[warning.rule] ?? 0) + 1;
    }
  return counts;
}

const design = await Bun.file(designFile).text();
const css = await Bun.file(tokensFile).text();
const generated = frontMatter(design, css);
const failures: string[] = [];

if (!check) {
  await Bun.write(designFile, generated);
  console.log("design: wrote DESIGN.md's colors, rounded and spacing from ui/tokens.css.");
} else if (generated !== design)
  failures.push("DESIGN.md's token groups differ from ui/tokens.css. Run `bun run design`.");
for (const ref of brokenReferences(generated))
  failures.push(`DESIGN.md's front matter refers to {${ref}}, which it does not define.`);

const counts = await lintCounts();
const lintFailures: string[] = [];
const allowed: Counts = await Bun.file(allowlistFile).json();
// The allowlist may only shrink: against its copy at the merge base with origin/main (or --base
// <rev>), which this change cannot edit, no (file, rule) count may rise and no new one appear.
const baseArg = process.argv.indexOf("--base");
const baseRev =
  baseArg === -1
    ? Bun.spawnSync(["git", "merge-base", "HEAD", "origin/main"], { cwd: root.pathname })
        .stdout.toString()
        .trim()
    : process.argv[baseArg + 1];
const baseText = baseRev
  ? Bun.spawnSync(["git", "show", `${baseRev}:config/css-allowlist.json`], { cwd: root.pathname })
  : undefined;
if (!baseRev)
  console.warn(
    "design: no merge base with origin/main, so the allowlist is not compared with one.",
  );
else if (baseText?.exitCode === 0) {
  const before: Counts = JSON.parse(baseText.stdout.toString());
  for (const [file, rules] of Object.entries(allowed))
    for (const [rule, count] of Object.entries(rules)) {
      const was = before[file]?.[rule];
      if (was === undefined)
        lintFailures.push(
          `${file}: ${rule} is new to the allowlist since ${baseRev.slice(0, 7)}. Fix the findings instead.`,
        );
      else if (count > was)
        lintFailures.push(
          `${file}: the allowlist raises ${rule} from ${was} to ${count} since ${baseRev.slice(0, 7)}. It may only shrink.`,
        );
    }
}
for (const file of new Set([...Object.keys(counts), ...Object.keys(allowed)]))
  for (const rule of new Set([
    ...Object.keys(counts[file] ?? {}),
    ...Object.keys(allowed[file] ?? {}),
  ])) {
    const found = counts[file]?.[rule] ?? 0;
    const allows = allowed[file]?.[rule] ?? 0;
    if (found > allows)
      failures.push(`${file}: ${found} ${rule}, the allowlist takes ${allows}. Fix the new one.`);
    if (found < allows)
      failures.push(
        `${file}: ${found} ${rule}, the allowlist still takes ${allows}. Lower it to ${found}.`,
      );
  }

if (lintFailures.length > 0) {
  failures.push(...lintFailures);
  failures.push(
    "See each finding with `bunx stylelint --config config/stylelint.config.mjs <file>`.",
  );
}
if (failures.length > 0) {
  for (const failure of failures) console.error(failure);
  process.exit(1);
}
console.log(
  "design: DESIGN.md matches ui/tokens.css, and the CSS lint matches config/css-allowlist.json.",
);
