// A release, from changesets to npm. Each step is a command, and the two that leave the machine,
// pushing a tag and publishing, stay a person's.
//
// `bun run release:version`: applies the pending changesets (`changeset version`), refreshes
// bun.lock for the template ranges it moved, and prints the tags the new versions call for.
//
// `bun run release:tag [--yes]`: preview the missing release tags, then create and push them with --yes.
//
// `bun run release:verify <tag> [--out <dir>]`: what the tag workflow runs. The tag must name HEAD
// and the version of the package it names, it packs that package as npm would get it, and checks
// the packed manifest. For a host-v tag it also runs the host locally and asks GET /api which
// release it is. The tarball lands in dist/release by default and its path is printed.
//
// `bun run release:publish [--from <dir> --verified <value> ...] [--yes]`: the four public packages packed from this
// checkout, or whichever of them a folder of tarballs holds (the workflow's artifacts). Each must
// be at this checkout's version of its package, so run it from the commit the tags name. They are
// checked, then given to `npm publish --dry-run` in dependency order. Only with --yes does it run
// `npm publish`. A version already on the registry is skipped, so a publish that stopped part way
// is finished by running it again.
import { copyFile, mkdir, mkdtemp, readdir, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  exactVersion,
  git,
  releaseProblems,
  releaseSources,
  tagPrefix,
} from "../packages/operator/src/release-identity";

const root = join(import.meta.dir, "..");

export type Release = {
  /** The tag prefix: a release of version X.Y.Z is tagged `<tag>-vX.Y.Z`. */
  readonly tag: string;
  readonly name: string;
  readonly dir: string;
  /** Packages that share this one's version and tag without being published. */
  readonly with: readonly string[];
};

/**
 * The public packages, in the order they are published: the templates create-bricole copies
 * install the SDK and the CLI, so those go up first.
 */
export const releases: readonly Release[] = [
  { tag: "sdk", name: "@bricole/sdk", dir: "packages/sdk", with: [] },
  { tag: "bricole", name: "@bricole/cli", dir: "packages/publish", with: [] },
  { tag: "create-bricole", name: "create-bricole", dir: "packages/create", with: [] },
  // The release an operator deploys is the version of @bricole/operator they installed,
  // so the host and identity Workers it deploys carry that number too: changesets keeps the three
  // in one fixed group, and the deploy guard reads their one host-v tag from deployed Workers.
  {
    tag: tagPrefix,
    name: "@bricole/operator",
    dir: "packages/operator",
    with: ["apps/host", "apps/identity"],
  },
];

/** The release a tag names and its version, or undefined for any other tag. */
export function parseTag(tag: string): { release: Release; version: string } | undefined {
  for (const release of releases) {
    const version = exactVersion(tag, release.tag);
    if (version !== undefined) return { release, version };
  }
  return undefined;
}

/** What would stop npm from publishing a packed manifest as this release at this version. */
export function manifestProblems(text: string, release: Release, version: string): string[] {
  const manifest = JSON.parse(text) as Record<string, unknown>;
  const problems: string[] = [];
  if (manifest["name"] !== release.name)
    problems.push(`it is ${String(manifest["name"])}, not ${release.name}`);
  if (manifest["version"] !== version)
    problems.push(`its version is ${String(manifest["version"])}, not ${version}`);
  if (manifest["private"] === true) problems.push("it is marked private");
  if (text.includes("workspace:")) problems.push("it names a workspace range");
  if (
    release.name.startsWith("@") &&
    (manifest["publishConfig"] as { access?: unknown } | undefined)?.access !== "public"
  )
    problems.push("it is scoped and its publishConfig.access is not public");
  for (const field of ["license", "repository", "files"])
    if (manifest[field] === undefined) problems.push(`it has no ${field}`);
  return problems;
}

/** Runs a command to completion; its output is shown only when it fails. */
async function run(command: string[], cwd = root): Promise<string> {
  const child = Bun.spawn(command, { cwd, stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`${command.join(" ")} failed:\n${stdout}${stderr}`.trimEnd());
  return stdout;
}

/** Runs a command with the terminal attached, as npm needs for a one-time password. */
async function attached(command: string[]): Promise<number> {
  return Bun.spawn(command, { cwd: root, stdio: ["inherit", "inherit", "inherit"] }).exited;
}

async function sourceVersion(dir: string, cwd = root): Promise<string> {
  const { version }: { version?: string } = await Bun.file(join(cwd, dir, "package.json")).json();
  if (version === undefined) throw new Error(`${dir}/package.json has no version.`);
  return version;
}

async function packedManifest(tarball: string): Promise<string> {
  const archive = new Bun.Archive(await Bun.file(tarball).bytes());
  const manifest = (await archive.files("package/package.json")).get("package/package.json");
  if (manifest === undefined) throw new Error(`${tarball} holds no package/package.json.`);
  return manifest.text();
}

/**
 * Packs each release into `out` the way its package is built for others: the SDK and the CLI
 * through `bun run pack`, create-bricole through its own tarball script, the operator from its
 * folder. Returns each tarball's path by package name.
 */
async function pack(wanted: readonly Release[], out: string): Promise<Map<string, string>> {
  const scratch = await mkdtemp(join(tmpdir(), "bricole-release-"));
  try {
    const names = new Set(wanted.map((r) => r.name));
    if (names.has("@bricole/sdk") || names.has("@bricole/cli"))
      await run(["bun", "tools/pack.ts", "--out", scratch]);
    if (names.has("create-bricole"))
      await run(["bun", "packages/create/pack.ts", "--out", scratch]);
    if (names.has("@bricole/operator"))
      await run(
        ["bun", "pm", "pack", "--destination", scratch, "--quiet"],
        join(root, "packages/operator"),
      );
    await mkdir(out, { recursive: true });
    const found = await tarballs(scratch);
    const packed = new Map<string, string>();
    for (const release of wanted) {
      const from = found.get(release.name);
      if (from === undefined) throw new Error(`Packing ${release.dir} wrote no tarball.`);
      const to = join(out, basename(from));
      await rename(from, to);
      packed.set(release.name, to);
    }
    return packed;
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

/** The tarballs in a folder, by the package name each one's manifest gives. */
async function tarballs(dir: string): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  for (const file of (await readdir(dir)).filter((f) => f.endsWith(".tgz"))) {
    const path = join(dir, file);
    const { name }: { name: string } = JSON.parse(await packedManifest(path));
    if (found.has(name)) throw new Error(`${dir} holds two tarballs of ${name}.`);
    found.set(name, path);
  }
  return found;
}

/** Throws unless the tarball is this release at this version, as npm would publish it. */
async function assertPublishable(tarball: string, release: Release, version: string) {
  const problems = manifestProblems(await packedManifest(tarball), release, version);
  if (problems.length > 0)
    throw new Error(`${basename(tarball)} cannot be published: ${problems.join("; ")}.`);
}

/**
 * Throws unless the operator tarball carries the bundle of exactly this release, tagged on HEAD
 * of the checkout at `cwd`, with every file its release.json lists and no other: the bundle is
 * what it deploys.
 */
async function assertReleaseBundle(tarball: string, version: string, cwd = root) {
  const problems = await releaseBundleProblems(tarball, version, cwd);
  if (problems.length > 0)
    throw new Error(`${basename(tarball)} cannot be published: ${problems.join("; ")}.`);
}

async function releaseBundleProblems(tarball: string, version: string, cwd: string) {
  const scratch = await mkdtemp(join(tmpdir(), "bricole-release-bundle-"));
  try {
    const archive = new Bun.Archive(await Bun.file(tarball).bytes());
    await archive.extract(scratch, { glob: "package/release/**" });
    const bundle = join(scratch, "package/release");
    if (!(await Bun.file(join(bundle, "release.json")).exists()))
      return ["it carries no release bundle"];
    return (await releaseProblems(bundle, version, cwd)).map((problem) => `its bundle: ${problem}`);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

async function pendingChangesets() {
  return (await readdir(join(root, ".changeset"))).some(
    (file) => file.endsWith(".md") && file !== "README.md",
  );
}

// create-bricole embeds the catalog from Git. Changesets cannot see that dependency,
// including edits it makes to the templates' own SDK and CLI ranges during versioning.
export async function staleCreator(cwd = root): Promise<boolean> {
  const tag = `refs/tags/create-bricole-v${await sourceVersion("packages/create", cwd)}`;
  if (!git(["rev-parse", "-q", "--verify", tag], cwd)) return false;
  const index = "templates/index.json";
  const { templates }: { templates: { path: string }[] } = await Bun.file(join(cwd, index)).json();
  const paths = [index, ...templates.map(({ path }) => `templates/${path}`)];
  const changed = git(["diff", "--name-only", tag, "--", ...paths], cwd);
  if (changed === undefined) throw new Error(`Cannot compare the templates with ${tag}.`);
  return changed !== "";
}

async function runChangesets() {
  if ((await attached([join(root, "node_modules/.bin/changeset"), "version"])) !== 0)
    throw new Error("changeset version failed.");
}

async function applyChangesets(): Promise<void> {
  const pending = await pendingChangesets();
  if (pending) await runChangesets();
  const patch = await staleCreator();
  if (patch) {
    await Bun.write(
      join(root, ".changeset/embedded-templates.md"),
      '---\n"create-bricole": patch\n---\n\nNew projects use the updated templates and their package versions.\n',
    );
    await runChangesets();
  }
  if (pending || patch) await run(["bun", "install"]);
  const tags = (await releaseTags()).filter(
    (tag) => !git(["rev-parse", "-q", "--verify", `refs/tags/${tag}`], root),
  );
  console.log(
    tags.length
      ? `After merging to main, preview with bun run release:tag. New tags: ${tags.join(", ")}.`
      : "Every version already has its tag.",
  );
}

async function releaseTags() {
  return Promise.all(
    releases.map(async (release) => {
      const tag = `${release.tag}-v${await sourceVersion(release.dir)}`;
      if (!parseTag(tag)) throw new Error(`Invalid release tag: ${tag}.`);
      return tag;
    }),
  );
}

async function requireVersioned() {
  if ((await pendingChangesets()) || (await staleCreator()))
    throw new Error(
      "Pending changesets or changed embedded templates. Run bun run release:version first.",
    );
}

async function tagReleases(yes: boolean) {
  const head = cleanHead();
  if (
    git(["branch", "--show-current"], root) !== "main" ||
    git(["status", "--porcelain"], root) !== ""
  )
    throw new Error("Run release:tag from a clean main branch.");
  await requireVersioned();
  const tags = await releaseTags();
  const main = "refs/heads/main";
  const refs = tags.map((tag) => `refs/tags/${tag}`);
  const remote = await run(["git", "ls-remote", "--refs", "origin", main, ...refs]);
  const ids = new Map<string, string>();
  for (const line of remote.split("\n")) {
    const [id, ref] = line.split("\t");
    if (id && ref) ids.set(ref, id);
  }
  if (ids.get(main) !== head)
    throw new Error("Local main and origin/main must name the same commit.");
  const plan = [];
  for (const tag of tags) {
    const ref = `refs/tags/${tag}`;
    const local = git(["rev-parse", "-q", "--verify", ref], root);
    if (ids.has(ref)) {
      if (ids.get(ref) !== local)
        throw new Error(`Fetch and check ${tag}: local and remote tags differ.`);
      continue;
    }
    if (local && git(["rev-parse", "--verify", `${ref}^{commit}`], root) !== head)
      throw new Error(`${tag} is not a tag on HEAD.`);
    plan.push({ tag, ref, local });
  }
  if (plan.length === 0) return console.log("Every version is already tagged on origin.");
  for (const { tag, local } of plan)
    console.log(`${local ? "Push" : "Create and push"} ${tag} at ${head}.`);
  if (!yes) return console.log("No changes. Run bun run release:tag --yes to push.");
  // GitHub skips workflows for pushes of more than three tags. Retry one tag at a time.
  for (const { tag, ref, local } of plan) {
    if (!local) await run(["git", "tag", "-a", tag, "-m", tag, head]);
    await run(["git", "push", "--no-follow-tags", "origin", ref]);
  }
}

/** Include the template and build inputs as well as the Workers and packages. */
export function cleanHead(cwd = root): string {
  const head = git(["rev-parse", "--verify", "HEAD"], cwd);
  const changes = git(
    [
      "status",
      "--porcelain",
      "--untracked-files=all",
      "--",
      ...releaseSources,
      "templates",
      "tools",
      "LICENSE",
      "tsconfig.base.json",
    ],
    cwd,
  );
  if (head === undefined || changes !== "")
    throw new Error("Use a clean checkout of the tagged commit.");
  return head;
}

async function checkTag(release: Release, version: string, head: string, cwd = root) {
  const tag = `${release.tag}-v${version}`;
  const tagged = git(["rev-parse", "--verify", "-q", `refs/tags/${tag}^{commit}`], cwd);
  if (tagged === undefined || tagged !== head) throw new Error(`${tag} is not a tag on HEAD.`);
  for (const dir of [release.dir, ...release.with]) {
    const found = await sourceVersion(dir, cwd);
    if (found !== version) throw new Error(`${tag} names ${version}, but ${dir} is at ${found}.`);
  }
}

/** Obtain this value separately from the archive, from the successful tag job. */
export async function verification(tag: string, head: string, tarball: string): Promise<string> {
  const digest = new Bun.CryptoHasher("sha256")
    .update(await Bun.file(tarball).bytes())
    .digest("hex");
  return `${tag}@${head}:${digest}`;
}

async function verify(tag: string, out: string): Promise<void> {
  const parsed = parseTag(tag);
  if (parsed === undefined)
    throw new Error(
      `${tag} is not a release tag: ${releases.map((r) => `${r.tag}-vX.Y.Z`).join(", ")}.`,
    );
  const { release, version } = parsed;
  const head = cleanHead();
  await requireVersioned();
  await checkTag(release, version, head);
  const tarball = (await pack([release], out)).get(release.name);
  if (tarball === undefined) throw new Error(`Packing ${release.dir} wrote no tarball.`);
  await assertPublishable(tarball, release, version);
  if (release.tag === tagPrefix) {
    await assertReleaseBundle(tarball, version);
    const served = await servedRelease();
    if (served !== version)
      throw new Error(`${tag} names ${version}, but GET /api reports ${served}.`);
  }
  if (cleanHead() !== head) throw new Error("HEAD moved during verification.");
  console.log(`--verified ${await verification(tag, head, tarball)}`);
  console.log(tarball);
}

/** Whether any process of the group led by `pid` is still running. */
function groupAlive(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * The release GET /api reports on the host as `bun run dev` builds and runs it, with fictional
 * settings and a throwaway state folder. It runs in its own process group, since the dev script
 * starts Wrangler, which starts workerd, and only the group reaches them all.
 */
async function servedRelease(): Promise<string> {
  await run(["bun", "run", "--filter", "@bricole/shell", "build"]);
  const work = await mkdtemp(join(tmpdir(), "bricole-release-host-"));
  const listener = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const { port } = listener;
  listener.stop(true);
  const log = join(work, "wrangler.log");
  const host = Bun.spawn(
    [
      "bun",
      "run",
      "dev",
      "--port",
      String(port),
      "--persist-to",
      join(work, "state"),
      "--env-file",
      "/dev/null",
      "--show-interactive-dev-session=false",
    ],
    {
      cwd: join(root, "apps/host"),
      stdout: Bun.file(log),
      stderr: Bun.file(log),
      env: { PATH: process.env["PATH"] ?? "", HOME: process.env["HOME"] ?? "" },
      detached: true,
    },
  );
  try {
    for (const deadline = Date.now() + 90_000; Date.now() < deadline; await Bun.sleep(500)) {
      const answer = await fetch(`http://127.0.0.1:${port}/api`).catch(() => undefined);
      if (answer?.ok !== true) continue;
      const { release } = (await answer.json()) as { release?: unknown };
      return String(release);
    }
    throw new Error(`The host did not answer GET /api:\n${await Bun.file(log).text()}`);
  } finally {
    for (const signal of ["SIGTERM", "SIGKILL"] as const) {
      if (!groupAlive(host.pid)) break;
      process.kill(-host.pid, signal);
      for (let waited = 0; waited < 10_000 && groupAlive(host.pid); waited += 100)
        await Bun.sleep(100);
    }
    await rm(work, { recursive: true, force: true });
  }
}

/** Whether npm holds this version: E404 is no, any other failure stops the publish. */
async function onRegistry(name: string, version: string): Promise<boolean> {
  const listed = Bun.spawnSync(["npm", "view", `${name}@${version}`, "version", "--json"]);
  if (listed.exitCode === 0 && listed.stdout.toString().trim() !== "") return true;
  const output = `${listed.stdout.toString()}${listed.stderr.toString()}`;
  if (/E404/.test(output) || (listed.exitCode === 0 && output.trim() === "")) return false;
  throw new Error(`npm view ${name}@${version} failed:\n${output}`.trimEnd());
}

/** Only an unpublished version needs its tag on this commit. Check downloaded bytes
 * before extracting anything from an operator bundle. */
export async function checkCandidate(
  candidate: {
    release: Release;
    version: string;
    tarball: string;
    published: boolean;
    head: string;
    verified: readonly string[] | undefined;
  },
  cwd = root,
) {
  const { release, version, tarball, published, head, verified } = candidate;
  await assertPublishable(tarball, release, version);
  if (published) return undefined;
  await checkTag(release, version, head, cwd);
  const tag = `${release.tag}-v${version}`;
  if (verified !== undefined && !verified.includes(await verification(tag, head, tarball)))
    throw new Error(
      `${basename(tarball)} needs a matching --verified value from the successful ${tag} workflow.`,
    );
  if (release.tag === tagPrefix) await assertReleaseBundle(tarball, version, cwd);
  return { release, version, tarball };
}

async function publish(
  from: string | undefined,
  yes: boolean,
  verified: readonly string[],
): Promise<void> {
  if (from === undefined && verified.length > 0) throw new Error("--verified requires --from.");
  const stage = await mkdtemp(join(tmpdir(), "bricole-release-publish-"));
  try {
    const head = cleanHead();
    await requireVersioned();
    // Build directly in private staging. For downloaded artifacts only the bytes staged
    // here are checked against the workflow output and later passed to npm.
    const found = from === undefined ? await pack(releases, stage) : await tarballs(from);
    const unknown = [...found.keys()].filter((name) => !releases.some((r) => r.name === name));
    if (unknown.length > 0) throw new Error(`${from} holds tarballs of ${unknown.join(", ")}.`);
    if (found.size === 0) throw new Error(`${from} holds no tarball.`);
    const plan: { release: Release; version: string; tarball: string }[] = [];
    // Every tarball is checked before anything is published, and in dependency order.
    for (const release of releases) {
      const source = found.get(release.name);
      if (source === undefined) continue;
      const tarball = from === undefined ? source : join(stage, `${release.tag}.tgz`);
      if (from !== undefined) await copyFile(source, tarball);
      // The version this checkout releases, not the tarball's own, so a stale artifact is refused.
      const version = await sourceVersion(release.dir);
      const candidate = await checkCandidate({
        release,
        version,
        tarball,
        head,
        published: await onRegistry(release.name, version),
        verified: from === undefined ? undefined : verified,
      });
      if (candidate === undefined)
        console.log(`${release.name}@${version} is already on npm; skipped.`);
      else plan.push(candidate);
    }
    if (cleanHead() !== head) throw new Error("HEAD moved during the publish checks.");
    if (plan.length === 0) return;
    console.log(
      ["The publish, in this order:", ...plan.map((p) => `  npm publish ${p.tarball}`)].join("\n"),
    );
    for (const { release, version, tarball } of plan) {
      console.log(`\n${yes ? "Publishing" : "Dry run of"} ${release.name}@${version}`);
      const command = ["npm", "publish", ...(yes ? [] : ["--dry-run"]), tarball];
      if ((await attached(command)) !== 0) throw new Error(`${command.join(" ")} failed.`);
    }
    if (!yes) console.log("\nNothing was published. Run again with --yes to publish.");
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({
    args: Bun.argv.slice(2),
    options: {
      out: { type: "string" },
      from: { type: "string" },
      verified: { type: "string", multiple: true },
      yes: { type: "boolean" },
    },
    allowPositionals: true,
  });
  const [command, ...rest] = positionals;
  if (command === "version" && rest.length === 0) await applyChangesets();
  else if (command === "tag" && rest.length === 0) await tagReleases(values.yes === true);
  else if (command === "verify" && rest.length === 1 && rest[0] !== undefined)
    await verify(rest[0], resolve(values.out ?? join(root, "dist/release")));
  else if (command === "publish" && rest.length === 0)
    await publish(
      values.from === undefined ? undefined : resolve(values.from),
      values.yes === true,
      values.verified ?? [],
    );
  else
    throw new Error(
      "bun tools/release.ts version | tag [--yes] | verify <tag> [--out <dir>] | publish [--from <dir> --verified <value> ...] [--yes]",
    );
}
