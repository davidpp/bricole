// Where the release this program checks and deploys lives. In a checkout of the
// repository it is the checkout, built as `check` builds it. Installed, it is the bundle the
// package carries in release/, built at pack time by src/bundle.ts. `check`, `plan` and `deploy`
// all take their release from here.
import { existsSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import type { History } from "./deploy/rollback";
import { readBundle, type BundleManifest } from "./release-identity";
import { failure, packageDir, pasted, program, shown, usageError, version } from "./program";

const root = join(packageDir, "..", "..");
export const bundleDir = join(packageDir, "release");

/** release/release.json, with the migration surfaces an installed plan reports rollback from. */
export type Manifest = BundleManifest & {
  /**
   * The migration surfaces of this release and of each earlier host-v release, from which an
   * installed plan reports migration effects and the oldest rollback target. Absent from a pack
   * of a changed checkout, whose surfaces Git does not hold.
   */
  readonly history?: History;
};

export type Release = {
  readonly from: "checkout" | "bundle";
  /** The folders holding each Worker's base `wrangler.jsonc`, against which its paths resolve. */
  readonly hostDir: string;
  readonly identityDir: string;
  /** The bundle's manifest, with the SHA-256 of release.json itself; undefined in a checkout. */
  readonly manifest: (Manifest & { readonly digest: string }) | undefined;
};

/** Whether this program runs from a checkout of the repository rather than an installed copy. */
export const fromCheckout = () =>
  !packageDir.split(sep).includes("node_modules") &&
  existsSync(join(root, "apps", "host", "wrangler.jsonc"));

/** The manifest of the bundle in `dir`, refused unless its files are exactly those it lists. */
export async function verifyBundle(dir: string): Promise<NonNullable<Release["manifest"]>> {
  const { manifest, digest, changed } = await readBundle(dir);
  if (changed.length > 0)
    throw failure(
      `The release bundle in ${dir} does not match its release.json (${changed.slice(0, 3).join(", ")}${changed.length > 3 ? ", …" : ""}), so this copy of @bricole/operator was changed after it was packed.`,
      `bun add --exact @bricole/operator@${manifest.version}`,
    );
  return { ...(manifest as Manifest), digest };
}

/**
 * The release, or a refusal naming the fix. `retry` is the command again as words after the
 * program, every flag kept and every path absolute, so the line still means the same after `cd`.
 */
export async function requireRelease(retry: readonly string[]): Promise<Release> {
  if (fromCheckout())
    return {
      from: "checkout",
      hostDir: join(root, "apps", "host"),
      identityDir: join(root, "apps", "identity"),
      manifest: undefined,
    };
  if (existsSync(join(bundleDir, "release.json")))
    return {
      from: "bundle",
      hostDir: join(bundleDir, "host"),
      identityDir: join(bundleDir, "identity"),
      manifest: await verifyBundle(bundleDir),
    };
  // A package without release/ was not packed by its prepack script: a copy of src/ alone.
  throw failure(
    `This copy of bricole-operator carries no release bundle (${bundleDir}) to ${retry[0]}, and it does not run from a checkout of the repository.`,
    `bun add --exact @bricole/operator@${await version()} && ${program} ${retry.map((word) => pasted(word)).join(" ")}`,
  );
}

const inNodeModules = (path: string) => resolve(path).split(sep).includes("node_modules");

/**
 * The folder that holds what a run generates: the configurations `check` writes, deploy's lock
 * and its run folders. It sits beside the operator file, or in the working folder when that file
 * is inside node_modules (a shipped example), and never inside an installed package. It ignores
 * itself, so an operator's repository needs no .gitignore entry.
 */
export async function workFolder(file: string): Promise<string> {
  // Through any symbolic link, so a link to a file in node_modules counts as in it.
  const parent = [dirname(await realpath(file)), await realpath(process.cwd())].find(
    (dir) => !inNodeModules(dir),
  );
  if (parent === undefined)
    throw usageError(
      `${shown(file)} and the working folder are both inside node_modules, where bricole-operator never writes. Run it from your own folder, or copy the file there.`,
    );
  const dir = join(parent, ".bricole-operator");
  const ignore = Bun.file(join(dir, ".gitignore"));
  if (!(await ignore.exists())) await Bun.write(ignore, "*\n");
  return dir;
}
