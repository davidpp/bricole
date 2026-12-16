// What a release is and how a pack names one: the sources it is built from, the tag grammar, the
// tag and commit a pack derives from Git, and the check that a bundle holds exactly the files its
// release.json lists. The pack, the checkout's deploy, the planner, the rollback report and the
// repository's release scripts all read release identity from here, so none can drift.
import { readdir } from "node:fs/promises";
import { join, posix, relative, sep } from "node:path";
import { spawnSync } from "./process";

const root = join(import.meta.dir, "../../..");

/** The prefix of the tag that names a host release: version X.Y.Z is tagged `host-vX.Y.Z`. */
export const tagPrefix = "host";
export const releaseTag = (version: string) => `${tagPrefix}-v${version}`;

/** The sources a release is built from. A pack is clean when Git sees none of them changed. */
export const releaseSources = [
  "apps/host",
  "apps/identity",
  "packages",
  "bun.lock",
  "package.json",
];

/**
 * `env` without Git's own variables, for a child that runs Git in another repository: a Git hook
 * exports GIT_DIR and GIT_INDEX_FILE, which would point that Git back at this one.
 */
export function withoutGitVariables(
  env: Record<string, string | undefined>,
): Record<string, string | undefined> {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !name.startsWith("GIT_")));
}

// Resolve the repository from cwd even inside a Git hook, which exports its own index and gitdir.
export function runGit(args: string[], cwd = root) {
  return spawnSync(["git", ...args], {
    cwd,
    env: { PATH: process.env["PATH"], HOME: process.env["HOME"] },
    stdout: "pipe",
    stderr: "pipe",
  });
}

/** Git's trimmed output, or undefined when it fails. */
export function git(args: string[], cwd = root) {
  const result = runGit(args, cwd);
  return result.exitCode === 0 ? result.stdout.toString().trim() : undefined;
}

/** Git's porcelain status of the release sources: empty when clean, undefined when Git fails. */
export function sourceChanges(cwd = root): string | undefined {
  return git(["status", "--porcelain", "--untracked-files=all", "--", ...releaseSources], cwd);
}

/**
 * A release tag: `host-vX.Y.Z`, `git describe`'s `host-vX.Y.Z-N-gSHA`, some commit after X.Y.Z
 * (`after`), or a bare commit before any release; each with an optional `-dirty` when the release
 * sources differed from that commit. A dirty build is no commit, so nothing can order it.
 */
export type ReleaseTag = {
  readonly version: readonly [number, number, number] | undefined;
  readonly after: boolean;
  readonly dirty: boolean;
};

const grammar = (prefix: string) =>
  new RegExp(
    `^(?:${prefix}-v(\\d+)\\.(\\d+)\\.(\\d+)(?:-(\\d+)-g[0-9a-f]+)?|([0-9a-f]{7,40}))(-dirty)?$`,
  );
const hostGrammar = grammar(tagPrefix);

export function parseReleaseTag(tag: string | undefined): ReleaseTag | undefined {
  const match = hostGrammar.exec(tag ?? "");
  if (match === null) return undefined;
  return {
    version:
      match[1] === undefined ? undefined : [Number(match[1]), Number(match[2]), Number(match[3])],
    // `-0-gSHA` is the tagged commit itself.
    after: match[4] !== undefined && Number(match[4]) > 0,
    dirty: match[6] !== undefined,
  };
}

const exact = (tag: string | undefined) =>
  tag !== undefined && parseReleaseTag(tag)?.dirty === false
    ? tag.replace(/-0-g[0-9a-f]+$/, "")
    : tag;

/**
 * Whether two tags name the same release: equal, or one is `git describe`'s `<tag>-0-gSHA` for
 * the commit the other tag names, as a checkout on another version's tag describes itself.
 */
export function sameRelease(a: string | undefined, b: string | undefined): boolean {
  return a !== undefined && b !== undefined && exact(a) === exact(b);
}

/** Whether a tag names a commit Git can resolve: any release tag form but a dirty one. */
export const isReleaseRef = (tag: string) => parseReleaseTag(tag)?.dirty === false;

/** The version an exact release tag `<prefix>-vX.Y.Z` names, or undefined for any other string. */
export function exactVersion(tag: string, prefix: string): string | undefined {
  const match = new RegExp(`^${prefix}-v(\\d+\\.\\d+\\.\\d+)$`).exec(tag);
  return match?.[1];
}

export type Identity = {
  /** The commit the pack or deploy starts from. */
  readonly head: string;
  /**
   * `host-v<version>` only when the release sources are clean and HEAD carries that tag; else
   * the long describe form, or the short commit before any release, marked -dirty when the
   * release sources differ from HEAD. Edits outside them never mark it.
   */
  readonly tag: string;
  /** HEAD, marked -dirty when the release sources differ from it. */
  readonly commit: string;
  readonly clean: boolean;
};

/** The release identity of the checkout at `cwd` for `version`. Throws when Git cannot tell. */
export function identify(version: string, cwd = root): Identity {
  const must = (args: string[]) => {
    const out = git(args, cwd);
    if (out === undefined) throw new Error(`git ${args.join(" ")} failed in ${cwd}.`);
    return out;
  };
  const head = must(["rev-parse", "--verify", "HEAD"]);
  const clean =
    must(["status", "--porcelain", "--untracked-files=all", "--", ...releaseSources]) === "";
  const tag = releaseTag(version);
  const tagged = clean && carriesTag(tag, cwd);
  const described = must([
    "describe",
    "--tags",
    "--long",
    "--always",
    // A fixed length, whatever core.abbrev says, so the commit always fits the tag grammar.
    "--abbrev=7",
    "--match",
    `${tagPrefix}-v*`,
  ]);
  return {
    head,
    tag: tagged ? tag : clean ? described : `${described}-dirty`,
    commit: clean ? head : `${head}-dirty`,
    clean,
  };
}

/** Whether HEAD carries `tag`. */
export function carriesTag(tag: string, cwd = root): boolean {
  return (git(["tag", "--points-at", "HEAD", "--list", tag], cwd) ?? "").split("\n").includes(tag);
}

/** release/release.json: what the bundle is, and the SHA-256 of every other file in release/. */
export type BundleManifest = {
  readonly version: string;
  readonly tag: string;
  readonly commit: string;
  readonly files: Readonly<Record<string, string>>;
};

const sha256 = (bytes: Uint8Array) => new Bun.CryptoHasher("sha256").update(bytes).digest("hex");

/** A relative POSIX path in normal form: no `.` or `..` segment, no empty one, no backslash. */
const normalized = (file: string) =>
  file !== "" &&
  !file.includes("\\") &&
  posix.normalize(file) === file &&
  !posix.isAbsolute(file) &&
  file.split("/").every((part) => part !== "." && part !== "..");

/**
 * The bundle in `dir` (release/ of a package, installed or extracted from its tarball): its
 * manifest, the SHA-256 of release.json, and every file that is unlisted, missing or altered.
 * An unlisted file counts too: deploy reads folders such as the identity migrations whole, so an
 * added SQL file would otherwise reach the database.
 */
export async function readBundle(
  dir: string,
): Promise<{ manifest: BundleManifest; digest: string; changed: string[] }> {
  const bytes = await Bun.file(join(dir, "release.json")).bytes();
  const manifest = JSON.parse(new TextDecoder().decode(bytes)) as BundleManifest;
  const present = (await readdir(dir, { recursive: true, withFileTypes: true }))
    .filter((entry) => !entry.isDirectory())
    // release.json lists POSIX paths, whatever this system's separator.
    .map((entry) => relative(dir, join(entry.parentPath, entry.name)).split(sep).join("/"))
    .filter((file) => file !== "release.json");
  const listed = Object.keys(manifest.files);
  // Both directions on literal names: a listed path that is not in normal form could name a
  // file outside release/ or the same file twice, and on a case-insensitive disk a listed name
  // could open a file stored under another.
  const changed = [
    ...present.filter((file) => !Object.hasOwn(manifest.files, file)),
    ...listed.filter((file) => !normalized(file) || !present.includes(file)),
  ];
  for (const [file, digest] of Object.entries(manifest.files)) {
    if (changed.includes(file)) continue;
    const copy = Bun.file(join(dir, file));
    if (sha256(await copy.bytes()) !== digest) changed.push(file);
  }
  if (Object.keys(manifest.files).length === 0) changed.push("(release.json lists no file)");
  return { manifest, digest: sha256(bytes), changed };
}

/**
 * What stops the bundle in `dir` from being what a pack of the checkout at `cwd` at `version`
 * should be. Its files must match its release.json and its version must be `version`. A release
 * (`release` set, or a bundle tagged `host-v<version>`) must also be built from HEAD, which
 * carries that tag. Any other bundle is a development build: its tag is a describe form of the
 * shared grammar, never an exact release tag, and it is built from HEAD, marked -dirty exactly
 * when its tag is. release:publish, release:verify and the pack check all ask this.
 */
export async function bundleProblems(
  dir: string,
  version: string,
  release: boolean,
  cwd = root,
): Promise<string[]> {
  const { manifest, changed } = await readBundle(dir);
  const tag = releaseTag(version);
  const head = git(["rev-parse", "--verify", "HEAD"], cwd);
  const problems: string[] = [];
  if (changed.length > 0)
    problems.push(
      `its files do not match its release.json (${changed.slice(0, 3).join(", ")}${changed.length > 3 ? ", …" : ""})`,
    );
  if (release || manifest.tag === tag) {
    if (manifest.version !== version || manifest.tag !== tag)
      problems.push(`it is ${manifest.tag} at ${manifest.version}, not ${tag}`);
    if (!carriesTag(tag, cwd)) problems.push(`HEAD does not carry ${tag}`);
    if (manifest.commit !== head)
      problems.push(`it was built from ${manifest.commit}, not HEAD (${head ?? "unreadable"})`);
    return problems;
  }
  const parsed = parseReleaseTag(manifest.tag);
  if (manifest.version !== version)
    problems.push(`its version is ${manifest.version}, not ${version}`);
  if (parsed === undefined || exactVersion(manifest.tag, tagPrefix) !== undefined)
    problems.push(`its tag ${manifest.tag} is no development build's`);
  const built = parsed?.dirty ? `${head}-dirty` : head;
  if (manifest.commit !== built)
    problems.push(`it was built from ${manifest.commit}, not ${built ?? "HEAD (unreadable)"}`);
  return problems;
}

/** What stops the bundle in `dir` from being published as release `version` of `cwd`. */
export const releaseProblems = (dir: string, version: string, cwd = root) =>
  bundleProblems(dir, version, true, cwd);
