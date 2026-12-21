// Compare checkout sources without executing code from an installed version.
import { join } from "node:path";
import {
  git,
  isReleaseRef,
  runGit,
  sameRelease,
  sourceChanges,
  tagPrefix,
} from "../release-identity";

const root = join(import.meta.dir, "../../../..");
// Every surface, by the report line that names it when it changes. The digest and the report
// both derive from this one list. Each surface's tests are left out by filtering the listing,
// since `git ls-tree` takes no exclude pathspec.
type Kind = "storage" | "validation" | "protocol" | "configuration";
const surfaces: readonly (readonly [string, Kind])[] = [
  ["apps/host/src/hosting/registry-store.ts", "storage"],
  ["apps/host/src/hosting/scope.ts", "storage"],
  ["apps/host/src/object/sqlite-migrations.ts", "storage"],
  ["apps/host/src/object/storage/migrate.ts", "storage"],
  ["apps/host/src/object/storage/migrations", "storage"],
  ["apps/host/src/object/directory/migrate.ts", "storage"],
  ["apps/host/src/object/directory/migrations", "storage"],
  ["apps/identity/migrations", "storage"],
  ["apps/host/src/domain/manifest.ts", "validation"],
  ["apps/host/src/object/operations/create.ts", "validation"],
  ["apps/host/src/object/operations/publish.ts", "validation"],
  ["packages/protocol/src", "protocol"],
  ["apps/host/wrangler.jsonc", "configuration"],
  ["apps/identity/wrangler.jsonc", "configuration"],
  ["packages/operator/src/generate.ts", "configuration"],
];

/** The kind of the surface holding `path`, or undefined for a file no surface covers. */
export function surfaceKind(path: string): Kind | undefined {
  return surfaces.find(([surface]) => path === surface || path.startsWith(`${surface}/`))?.[1];
}

/**
 * A release's migration surfaces: each file's Git blob ID by its path from the repository root,
 * and the Manifest schema's top-level fields where its source parses. A checkout reads them from
 * Git; an installed package reads the ones its release.json recorded at pack time.
 */
export type Surfaces = {
  readonly tag: string;
  readonly files: Readonly<Record<string, string>>;
  readonly manifestFields?: readonly string[];
};

/** What release.json records: the packed release's surfaces and each earlier release's, newest first. */
export type History = {
  readonly target: Surfaces;
  readonly releases: readonly Surfaces[];
};
/** Git distinguishes a non-ancestor (1) from an unavailable revision or history error. */
export function ancestorOfTarget(ref: string, cwd = root): boolean | undefined {
  if (!isReleaseRef(ref)) return undefined;
  const result = runGit(["merge-base", "--is-ancestor", ref, "HEAD"], cwd);
  return result.exitCode === 0 ? true : result.exitCode === 1 ? false : undefined;
}

const manifestPath = "packages/protocol/src/manifest.ts";

// A changed validator can affect nested fields and enum values as well. List recognizable
// top-level additions separately, keeping the conservative floor for all protocol changes.
function manifestFields(ref: string, cwd: string) {
  const source = git(["show", `${ref}:${manifestPath}`], cwd);
  const shape = source?.match(
    /export const Manifest = z\.strictObject\(\{\n([\s\S]*?)^\}\);/m,
  )?.[1];
  return shape === undefined
    ? undefined
    : [...shape.matchAll(/^  (\w+):/gm)].map((match) => match[1]!);
}

/**
 * The surfaces at `ref`, or undefined when Git cannot read it. `-z` lists raw paths, so a path
 * Git would quote under core.quotePath keys the same whatever that setting says.
 */
export function surfacesAt(ref: string, tag: string, cwd = root): Surfaces | undefined {
  const listing = git(["ls-tree", "-r", "-z", ref, "--", ...surfaces.map(([path]) => path)], cwd);
  if (listing === undefined) return undefined;
  const files: Record<string, string> = {};
  for (const entry of listing.split("\0")) {
    const match = /^\d+ blob ([0-9a-f]+)\t(.+)$/s.exec(entry);
    if (match && !match[2]!.endsWith(".test.ts") && surfaceKind(match[2]!))
      files[match[2]!] = match[1]!;
  }
  const fields = manifestFields(ref, cwd);
  return {
    tag,
    files,
    ...(fields === undefined ? {} : { manifestFields: fields }),
  };
}

/**
 * Every local host-v release tag reachable from `at`, newest first, with its surfaces. A tag
 * whose tree Git cannot read could hide a floor change, so the history ends before it; `strict`,
 * for the pack, refuses instead.
 */
export function releaseHistory(cwd = root, at = "HEAD", strict = false): Surfaces[] {
  const tags = git(
    ["tag", "--merged", at, "--sort=-version:refname", "--list", `${tagPrefix}-v*`],
    cwd,
  );
  if (tags === undefined && strict) throw new Error(`git could not list the host-v tags of ${at}.`);
  const releases: Surfaces[] = [];
  for (const tag of tags?.split("\n").filter(Boolean) ?? []) {
    const release = surfacesAt(tag, tag, cwd);
    if (release === undefined) {
      if (strict) throw new Error(`git could not read the tree of ${tag}.`);
      break;
    }
    releases.push(release);
  }
  return releases;
}

/**
 * What release.json records for the commit `head`, read at that commit and never at HEAD. Refused
 * when HEAD no longer names `head` or the release sources are no longer clean, since the bundle
 * was built from the working tree's files.
 */
export function recordHistory(head: string, tag: string, cwd = root): History {
  const target = surfacesAt(head, tag, cwd);
  if (target === undefined) throw new Error(`git could not read the tree of ${head}.`);
  const releases = releaseHistory(cwd, head, true);
  const now = git(["rev-parse", "--verify", "HEAD"], cwd);
  if (now !== head)
    throw new Error(`HEAD moved from ${head} to ${now ?? "nothing"} during the pack; pack again.`);
  // Called once the bundle holds its copies: a source edited after the first clean check would
  // otherwise ship under this commit's surfaces.
  const changes = sourceChanges(cwd);
  if (changes !== "")
    throw new Error(
      `The release sources changed during the pack (${changes?.split("\n")[0]?.trim() ?? "git status failed"}); pack again from a clean checkout.`,
    );
  return { target, releases };
}

/** The surface files whose blob differs between two releases, added and deleted ones included. */
export function changedSurfaces(from: Surfaces, to: Surfaces): string[] {
  const paths = new Set([...Object.keys(from.files), ...Object.keys(to.files)]);
  return [...paths].filter((path) => from.files[path] !== to.files[path]).toSorted();
}

export function oldestCompatible(
  target: string,
  history: readonly string[],
  matches: (tag: string) => boolean,
) {
  let oldest = target;
  for (const tag of history) {
    if (!isReleaseRef(tag) || !matches(tag)) break;
    oldest = tag;
  }
  return oldest;
}

/**
 * The report lines, from the deployed release's surfaces (undefined when they are unknown), the
 * target's, and the earlier releases newest first. Both the checkout and the installed package
 * report through this, so the two cannot disagree.
 */
export function describeEffects(
  from: Surfaces | undefined,
  head: Surfaces | undefined,
  releases: readonly Surfaces[],
  target: string,
  fresh: boolean,
) {
  const paths = from && head ? changedSurfaces(from, head) : undefined;
  const changed = (kind: Kind) => paths?.filter((path) => surfaceKind(path) === kind) ?? [];
  const [validation, protocol] = [changed("validation"), changed("protocol")];
  let manifest = "installed revision unavailable";
  if (paths && from) {
    const parts = [];
    if (validation.length) parts.push(`host validation sources changed (${validation.join(", ")})`);
    if (protocol.length) {
      const prior = from.manifestFields;
      const added = prior && head?.manifestFields?.filter((field) => !prior.includes(field));
      parts.push(
        `protocol sources changed (${protocol.join(", ")}). New top-level fields: ${added?.join(", ") || (added ? "none" : "unknown")}. Treat changed validators as a floor`,
      );
    }
    manifest = parts.join("; ") || "unchanged";
  }
  const effects = [
    fresh
      ? "Storage migrations: initialize the host ledgers and any identity database."
      : `Storage migration sources: ${changed("storage").join(", ") || (paths ? "unchanged" : "installed revision unavailable")}.`,
    `Manifest compatibility: ${fresh ? "first installation" : manifest}.`,
  ];
  const configuration = changed("configuration");
  if (!fresh && configuration.length)
    effects.push(`Worker configuration sources: ${configuration.join(", ")}.`);
  let oldest = target;
  // Stop at the first potentially incompatible release, even if still older releases happen to
  // have matching source trees.
  if (!fresh && paths && head && isReleaseRef(target)) {
    const byTag = new Map(releases.map((release) => [release.tag, release]));
    oldest = oldestCompatible(
      target,
      releases.map((release) => release.tag),
      (tag) => changedSurfaces(byTag.get(tag)!, head).length === 0,
    );
  }
  effects.push(
    `Oldest verified rollback target within Cloudflare's retention limits: ${oldest}${fresh ? " (first installation)" : oldest === target ? " (no earlier release verified)" : ""}.`,
  );
  return effects;
}

/** From a checkout: the deployed revision and the local release tags, read from Git. */
export function rollbackEffects(
  from: string | undefined,
  target: string,
  fresh: boolean,
  cwd = root,
) {
  const prior = from && isReleaseRef(from) ? surfacesAt(from, from, cwd) : undefined;
  const head = prior && surfacesAt("HEAD", target, cwd);
  return describeEffects(prior, head, prior ? releaseHistory(cwd) : [], target, fresh);
}

/**
 * From an installed package: the deployed release looked up by its tag in the history its
 * release.json carries, the target's own included. A tag the history lacks, such as a development
 * build or a newer release, leaves the comparison unavailable. Never Git: installed, `root` is no
 * checkout of this release.
 */
export function bundleEffects(
  from: string | undefined,
  history: History | undefined,
  target: string,
  fresh: boolean,
) {
  // The target's own entry too: a clean untagged build redeployed runs a describe tag that no
  // earlier release carries.
  const prior = [...(history?.releases ?? []), ...(history ? [history.target] : [])].find(
    (release) => sameRelease(release.tag, from),
  );
  return describeEffects(prior, history?.target, history?.releases ?? [], target, fresh);
}
