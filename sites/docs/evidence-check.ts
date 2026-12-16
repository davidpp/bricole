import { Manifest } from "@bricole/protocol";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const root = new URL("../../", import.meta.url);
const manifest = new URL("sites/docs/docs-evidence.json", root);
const pages = new URL("sites/docs/content/docs/", root);
// The contributor wiki is guarded the same way, keyed by its repo-relative path. The index and the
// maintenance rule describe no code, and the HTTP reference is generated and held by reference:check.
const wiki = new URL("wiki/", root);
const unguardedWiki = new Set(["README.md", "maintenance.md", "http-operations.md"]);
const evidence: Record<string, Record<string, string>> = JSON.parse(
  await readFile(manifest, "utf8"),
);
type Schema = { properties?: Record<string, Schema>; items?: Schema };

function propertyPaths(schema: Schema, prefix = ""): string[] {
  return Object.entries(schema.properties ?? {}).flatMap(([key, value]) => {
    const path = prefix + key;
    const children = value.items
      ? propertyPaths(value.items, path + "[].")
      : propertyPaths(value, path + ".");
    return [path, ...children];
  });
}

const args = process.argv.slice(2);
const review = args[1];
if (
  args.length &&
  !(args.length === 2 && args[0] === "--review" && review && Object.hasOwn(evidence, review))
) {
  console.error(
    "Usage: bun sites/docs/evidence-check.ts [--review <guide>]\nGuides: " +
      Object.keys(evidence).join(", "),
  );
  process.exit(2);
}

const errors: string[] = [];
const retiredNames = spawnSync(
  "git",
  ["grep", "-nIoE", "bricole[-]publish|@bricole[/]publish", "--", "."],
  { cwd: root, encoding: "utf8" },
);
if (retiredNames.status === 0) {
  errors.push("Use the current CLI name, bricole:\n" + retiredNames.stdout.trim());
} else if (retiredNames.status !== 1) {
  throw new Error(
    "Could not check tracked files for retired CLI names: " +
      (retiredNames.error?.message ?? retiredNames.stderr),
  );
}
const retiredManual = spawnSync(
  "git",
  ["grep", "-Il", "site[-]uqwv2gpohs66kcqck47x7px7io", "--", ".", ":!sites/docs/RELEASE.md"],
  { cwd: root, encoding: "utf8" },
);
if (retiredManual.status === 0) {
  errors.push("Use https://docs.bricole.app/docs/ in these files:\n" + retiredManual.stdout.trim());
} else if (retiredManual.status !== 1) {
  throw new Error(
    "Could not check tracked files for the retired manual address: " +
      (retiredManual.error?.message ?? retiredManual.stderr),
  );
}
const vaultLinks = spawnSync("git", ["grep", "-IlE", "obsidian:/{2}", "--", "."], {
  cwd: root,
  encoding: "utf8",
});
if (vaultLinks.status === 0) {
  errors.push("Replace private vault links in these files:\n" + vaultLinks.stdout.trim());
} else if (vaultLinks.status !== 1) {
  throw new Error(
    "Could not check tracked files for private links: " +
      (vaultLinks.error?.message ?? vaultLinks.stderr),
  );
}
const files = new Map<string, string>();
const pagePaths = (await readdir(fileURLToPath(pages), { recursive: true })).filter((path) =>
  /\.mdx?$/.test(path),
);
for (const name of await readdir(fileURLToPath(wiki))) {
  if (!name.endsWith(".md") || unguardedWiki.has(name)) continue;
  const key = `wiki/${name}`;
  files.set(key, key);
  if (!review && !Object.hasOwn(evidence, key)) {
    errors.push(
      `Missing source evidence for ${key}. Add its paths to sites/docs/docs-evidence.json.`,
    );
  }
}
for (const page of pagePaths) {
  const slug = page.replace(/\.mdx?$/, "");
  if (slug === "index") continue;
  if (files.has(slug)) errors.push(`Two manual pages use the same slug: ${slug}`);
  files.set(slug, page);
  if (!review && !Object.hasOwn(evidence, slug)) {
    errors.push(
      `Missing source evidence for ${page}. Add its paths to sites/docs/docs-evidence.json.`,
    );
  }
}
if (!review) {
  for (const slug of [
    "operator-configuration",
    "artifact-configuration",
    "developer-configuration",
  ]) {
    if (!Object.hasOwn(evidence, slug)) errors.push(`Missing configuration reference: ${slug}.`);
  }
}
const guides = review ? [review] : Object.keys(evidence);
for (const guide of guides) {
  const page = files.get(guide);
  if (!page) {
    errors.push(
      `Missing page for ${guide}: a manual guide under sites/docs/content/docs, or a wiki page.`,
    );
    continue;
  }
  // The operator table names every declared path; an acknowledged hash cannot cover a missing row.
  if (guide === "operator-configuration") {
    const schema: Schema = JSON.parse(
      await readFile(new URL("packages/operator/schema/config-1.json", root), "utf8"),
    );
    const article = await readFile(new URL(page, pages), "utf8");
    const paths = propertyPaths(schema);
    const rows = [...article.matchAll(/^\|\s*`([^`]+)`\s*\|/gm)].map((match) => match[1]!);
    for (const path of paths) {
      const count = rows.filter((row) => row === path).length;
      if (count !== 1) errors.push(`${page}: expected one field row for ${path}, found ${count}.`);
    }
    for (const row of rows) {
      if (!paths.includes(row))
        errors.push(`${page}: field row ${row} is absent from the operator schema.`);
    }
  }
  if (guide === "artifact-configuration" || guide === "developer-configuration") {
    const names =
      guide === "artifact-configuration"
        ? Object.keys(Manifest.shape)
        : [
            ...(await readFile(new URL("apps/host/.dev.vars.example", root), "utf8")).matchAll(
              /^([A-Z][A-Z0-9_]*)=/gm,
            ),
          ].map((match) => match[1]!);
    const article = await readFile(new URL(page, pages), "utf8");
    for (const name of names) {
      if (!article.includes("`" + name + "`"))
        errors.push(`${page}: document ${name} by its exact name in inline code.`);
    }
  }
  const sources = evidence[guide]!;
  if (!Object.keys(sources).length)
    errors.push(`No evidence paths for ${page} in sites/docs/docs-evidence.json`);
  const changed: string[] = [];
  for (const [path, previous] of Object.entries(sources)) {
    const bytes = await readFile(new URL(path, root)).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      errors.push(
        `Missing evidence for ${page}: ${path}. Update its source list in sites/docs/docs-evidence.json.`,
      );
    });
    if (!bytes) continue;
    const digest = createHash("sha256").update(bytes).digest("hex");
    if (review) sources[path] = digest;
    else if (previous !== digest) changed.push(path);
  }
  if (changed.length) {
    errors.push(
      `${page}: evidence changed in ${changed.join(", ")}. Review those changes against the guide, then run bun sites/docs/evidence-check.ts --review ${guide}.`,
    );
  }
}

if (errors.length) {
  console.error(errors.join("\n"));
  process.exit(1);
}
if (review) {
  await writeFile(manifest, JSON.stringify(evidence, null, 2) + "\n");
  console.log(`Recorded the evidence reviewed for ${files.get(review)}.`);
} else {
  console.log(`docs: ${guides.length} guides match their reviewed source evidence.`);
}
