// `--packages <dir>`: the package tarballs a contributor packed (`bun run pack`), by the name in
// each one's package.json, so a copy installs them in place of the registry's versions. The name
// is read from inside the tarball, never guessed from its file name.
import { readdir, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Failure, UsageError, command, hiddenValue, pasted, shown } from "./args";

/** The package name inside a tarball, or undefined when it holds no package.json with one. */
async function nameIn(tarball: string): Promise<string | undefined> {
  try {
    const files = await new Bun.Archive(await Bun.file(tarball).bytes()).files(
      "package/package.json",
    );
    const manifest: unknown = await files.get("package/package.json")?.json();
    return typeof manifest === "object" &&
      manifest !== null &&
      "name" in manifest &&
      typeof manifest.name === "string"
      ? manifest.name
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Package name to absolute tarball path for every `.tgz` in `dir`. Two tarballs of one package
 * are refused rather than one picked: packing again leaves the old one beside the new.
 */
export async function readTarballs(
  dir: string,
  cwd: string,
  argv: readonly string[],
): Promise<Map<string, string>> {
  const at = resolve(cwd, dir);
  // Each command that repeats the folder is decided from the name as typed, since resolving it
  // collapses a URL's `//` and leaves nothing that reads as one.
  const typed = (path: string) =>
    shown(dir, "<dir>") === dir ? pasted(path, "<dir>") : hiddenValue;
  const names = await readdir(at).catch(() => {
    throw new UsageError(
      `--packages ${shown(dir, "<dir>")} is not a folder; at the root of a Bricole checkout, pack the tarballs into it.`,
      `bun run pack --out ${typed(at)}`,
    );
  });
  const found = new Map<string, { file: string; modified: number }>();
  for (const file of names.filter((name) => name.endsWith(".tgz")).toSorted()) {
    const path = join(at, file);
    const name = await nameIn(path);
    if (name === undefined) continue;
    const modified = (await stat(path)).mtimeMs;
    const other = found.get(name);
    if (other !== undefined) {
      const older = other.modified <= modified ? other.file : file;
      throw new Failure(
        `--packages ${shown(dir, "<dir>")} holds two tarballs of ${name}, ${other.file} and ${file}; keep only the one you mean.`,
        `rm ${typed(join(dir, older))} && ${command(argv)}`,
      );
    }
    found.set(name, { file, modified });
  }
  if (found.size === 0)
    throw new UsageError(
      `--packages ${shown(dir, "<dir>")} holds no package tarballs; at the root of a Bricole checkout, pack them into it.`,
      `bun run pack --out ${typed(at)}`,
    );
  return new Map([...found].map(([name, { file }]) => [name, join(at, file)]));
}
