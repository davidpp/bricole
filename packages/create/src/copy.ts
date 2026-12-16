import { cp, lstat, mkdir, readdir, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

/**
 * Where a copy came from, written into its template.json: the creator and its version for the
 * templates it ships (with the commit when run from a checkout), or the repository, ref and
 * resolved commit for `--from`.
 */
export type CopiedFrom =
  | { readonly package: string; readonly version: string; readonly commit?: string }
  | { readonly repository: string; readonly ref: string; readonly commit: string };

/** Installs, build output and local state never travel with a template, nor does an artifact link. */
const skipped = new Set(["node_modules", "dist", ".wrangler", ".bricole"]);

/**
 * Whether a target folder can take a copy: absent and empty folders can. "blocked" is a path that
 * runs through a file, where no folder can be made.
 */
export async function targetState(target: string): Promise<"free" | "taken" | "blocked"> {
  let stats;
  try {
    stats = await lstat(target);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return "free";
    if (code === "ENOTDIR") return "blocked";
    throw error;
  }
  if (!stats.isDirectory()) return "taken";
  return (await readdir(target)).length === 0 ? "free" : "taken";
}

/**
 * Claims the target just before copying: creates it exclusively, or, if it exists, checks again
 * that it is an empty folder. The copy itself never overwrites, so a file that appears meanwhile
 * fails it. Returns whether it created the folder, so a failed copy can remove it, or "taken".
 */
export async function claim(target: string): Promise<boolean | "taken"> {
  await mkdir(dirname(target), { recursive: true });
  try {
    await mkdir(target);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    return (await targetState(target)) === "free" ? false : "taken";
  }
}

/**
 * Undoes a failed copy: removes the folder if this run created it, or else everything in it, since
 * it was empty when claimed and the copy overwrites nothing. A retry then finds it free.
 */
export async function undo(target: string, created: boolean): Promise<void> {
  if (created) return rm(target, { recursive: true, force: true });
  for (const entry of await readdir(target))
    await rm(join(target, entry), { recursive: true, force: true });
}

/**
 * Refuses a symbolic link at `path` or anywhere under it. A link in a fetched template could point
 * the copy, or the provenance write after it, outside the target.
 */
export async function assertNoLinks(path: string): Promise<void> {
  const stats = await lstat(path);
  if (stats.isSymbolicLink()) throw new Error(`${basename(path)} is a symbolic link; refused.`);
  if (!stats.isDirectory()) return;
  for (const entry of await readdir(path))
    if (!skipped.has(entry)) await assertNoLinks(join(path, entry));
}

/** Copies the folder's contents into the claimed, empty `to`, overwriting nothing. */
export async function copyFolder(from: string, to: string): Promise<void> {
  await assertNoLinks(from);
  for (const entry of await readdir(from)) {
    if (skipped.has(entry)) continue;
    await cp(join(from, entry), join(to, entry), {
      recursive: true,
      force: false,
      errorOnExist: true,
      filter: (path) => !skipped.has(basename(path)),
    });
  }
}

/** Replace the template author's provenance notes with the source of this copy. */
export function withProvenance(text: string, copiedFrom: CopiedFrom): string {
  const manifest: unknown = JSON.parse(text);
  if (typeof manifest !== "object" || manifest === null || Array.isArray(manifest))
    throw new Error("template.json is not an object.");
  if ("provenance" in manifest) delete manifest.provenance;
  return `${JSON.stringify({ ...manifest, copiedFrom }, null, 2)}\n`;
}

export async function writeProvenance(manifestPath: string, copiedFrom: CopiedFrom): Promise<void> {
  if ((await lstat(manifestPath)).isSymbolicLink())
    throw new Error(`${basename(manifestPath)} is a symbolic link; refused.`);
  const file = Bun.file(manifestPath);
  await Bun.write(manifestPath, withProvenance(await file.text(), copiedFrom));
}

/**
 * A folder's name as an npm package name: lowercase, with every run of characters npm refuses
 * turned into one hyphen, and no leading dot, underscore or hyphen.
 */
export function packageName(folder: string): string {
  const name = folder
    .toLowerCase()
    .replace(/[^a-z0-9._~-]+/g, "-")
    .replace(/^[._-]+|-+$/g, "")
    .slice(0, 214);
  return name === "" ? "app" : name;
}

type PackageJson = Record<string, unknown>;

const dependencyFields = [
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
] as const;

/**
 * The copy's package.json as a project of its own: named after its folder, with each dependency
 * whose tarball is in `tarballs` (from `--packages`) pointed at it. Every other range stays as the
 * template declares it.
 */
export function standAlone(
  packageJson: PackageJson,
  name: string,
  tarballs: ReadonlyMap<string, string>,
): PackageJson {
  const settled: PackageJson = { ...packageJson, name };
  for (const field of dependencyFields) {
    const declared = packageJson[field];
    if (typeof declared !== "object" || declared === null) continue;
    settled[field] = Object.fromEntries(
      Object.entries(declared).map(([dependency, range]) => {
        const tarball = tarballs.get(dependency);
        return [dependency, tarball === undefined ? range : `file:${tarball}`];
      }),
    );
  }
  return settled;
}

/** Applies standAlone to the copy's package.json, if it has one. */
export async function settlePackage(
  folder: string,
  name: string,
  tarballs: ReadonlyMap<string, string>,
): Promise<void> {
  const path = join(folder, "package.json");
  const file = Bun.file(path);
  if (!(await file.exists())) return;
  await Bun.write(
    path,
    `${JSON.stringify(standAlone(await file.json(), name, tarballs), null, 2)}\n`,
  );
}

/** Keep template-specific rules, then apply the project's defaults with final precedence. */
export async function writeGitignore(folder: string): Promise<void> {
  const file = Bun.file(join(folder, ".gitignore"));
  const existing = (await file.exists()) ? await file.text() : "";
  const rules = ["node_modules/", "dist/", ".env*", ".wrangler/"];
  if (existing) rules.push("!/.bricole/", "!/.bricole/artifact.json");
  const separator = existing && !existing.endsWith("\n") ? "\n" : "";
  await Bun.write(file, existing + separator + rules.join("\n") + "\n");
}

/** Writes `text` to `path` unless the template already has that file. */
export async function writeIfAbsent(path: string, text: string): Promise<void> {
  if (await Bun.file(path).exists()) return;
  await Bun.write(path, text);
}
