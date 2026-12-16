// `bun src/bundle.ts`, the package's prepack script: builds the release bundle into release/ from
// this checkout, so an installed @bricole/operator deploys with no checkout. Each
// Worker is bundled once here by `wrangler deploy --dry-run --outdir`, and its base configuration
// is rewritten to deploy those bytes as they are (`no_bundle`). release.json names the release
// and the SHA-256 of every file, and records the migration surfaces of this release and of every
// earlier host-v tag it can reach, from which an installed plan reports rollback effects. Not
// shipped: the package's `files` leave it out.
//
// `bun src/bundle.ts --clean`, the postpack script, deletes release/ again, so a checkout never
// holds a stale bundle. A lock beside release/ names the pack that built it (the process both
// scripts run under), so a second pack of the same checkout is refused while the first runs and
// postpack removes only its own pack's bundle. Under a pack whose scripts run in separate shells,
// release/ stays until the next pack, which finds the lock's process gone and rebuilds it.
import { cp, link, mkdir, readdir, rm } from "node:fs/promises";
import { basename, join, relative, resolve, sep } from "node:path";
import { readJsonc } from "./check";
import { recordHistory } from "./deploy/rollback";
import { alive } from "./deploy/secrets";
import type { Wrangler } from "./generate";
import { spawn } from "./process";
import { packageDir, version } from "./program";
import { bundleDir, type Manifest } from "./release";
import { git, identify } from "./release-identity";
import { wranglerBin } from "./wrangler";

const root = join(packageDir, "..", "..");

async function run(command: string[], cwd: string): Promise<void> {
  const child = spawn(command, {
    cwd,
    env: { ...process.env, WRANGLER_SEND_METRICS: "false", WRANGLER_HIDE_BANNER: "true" },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  if ((await child.exited) !== 0) throw new Error(`${command.join(" ")} failed:\n${out}${err}`);
}

const lockPath = join(packageDir, ".release.lock");

/**
 * Takes the lock for the pack this script runs under, or refuses while another pack holds it. The
 * lock is written in full under a temporary name and linked into place, so it never exists empty.
 */
async function lock(): Promise<void> {
  const staged = `${lockPath}.${process.pid}`;
  await Bun.write(staged, `${process.ppid}\n`);
  try {
    for (;;) {
      try {
        await link(staged, lockPath);
        return;
      } catch (error) {
        if ((error as { code?: string }).code !== "EEXIST") throw error;
      }
      const holder = Number((await Bun.file(lockPath).text()).trim());
      if (Number.isInteger(holder) && holder > 0 && alive(holder))
        throw new Error(
          `Another pack of @bricole/operator (process ${holder}) is building ${bundleDir}; run this one when it has finished.`,
        );
      await rm(lockPath, { force: true });
    }
  } finally {
    await rm(staged, { force: true });
  }
}

/** postpack: deletes release/ and the lock, if this script's pack took it. */
async function clean(): Promise<void> {
  const file = Bun.file(lockPath);
  if (!(await file.exists()) || Number((await file.text()).trim()) !== process.ppid) return;
  await rm(bundleDir, { recursive: true, force: true });
  await rm(lockPath, { force: true });
}

/** Every file under `dir`, relative to it as a POSIX path, sorted. */
async function files(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => relative(dir, join(entry.parentPath, entry.name)).split(sep).join("/"))
    .toSorted();
}

/**
 * esbuild writes each source map's `sources` relative to the output folder and its `sourceRoot`
 * as that folder's absolute path, which would carry the packer's own paths. Both are rewritten
 * relative to the repository root.
 */
async function anonymizeMap(path: string, outdir: string): Promise<void> {
  const map = (await Bun.file(path).json()) as { sources?: string[]; sourceRoot?: string };
  const base = map.sourceRoot || outdir;
  if (map.sources !== undefined)
    map.sources = map.sources.map((source) => relative(root, resolve(base, source)));
  delete map.sourceRoot;
  await Bun.write(path, JSON.stringify(map));
}

/**
 * Bundles the Worker whose source configuration is in `app` into `<out>/worker/` and writes the
 * base configuration that deploys those files unbundled. Its paths hold from `out`.
 */
async function bundleWorker(app: string, out: string): Promise<Wrangler> {
  const source = await readJsonc(join(app, "wrangler.jsonc"));
  const worker = join(out, "worker");
  await run(
    [wranglerBin(), "deploy", "--dry-run", "--config", "wrangler.jsonc", "--outdir", worker],
    app,
  );
  // Wrangler's README.md in the output carries a timestamp and is no module.
  await rm(join(worker, "README.md"), { force: true });
  const main = basename(String(source["main"])).replace(/\.ts$/, ".js");
  const written = await files(worker);
  if (!written.includes(main)) throw new Error(`Wrangler wrote no ${main} for ${app}.`);
  for (const file of written.filter((name) => name.endsWith(".map")))
    await anonymizeMap(join(worker, file), worker);
  // The modules beside the entry are the ones the source's Text rules matched: the facet wrapper
  // and the host pages' CSS. Unbundled, Wrangler finds them only through rules naming them.
  const modules = written.filter((name) => name !== main && !name.endsWith(".map"));
  const rules = (source["rules"] as Wrangler[] | undefined) ?? [];
  if (modules.length > 0 && !rules.every((rule) => rule["type"] === "Text"))
    throw new Error(`${app}'s rules are not all Text rules, which the bundle assumes.`);
  const base = Object.fromEntries(
    Object.entries(source).filter(([key]) => key !== "$schema" && key !== "rules"),
  );
  return {
    ...base,
    main: `worker/${main}`,
    no_bundle: true,
    ...(modules.length === 0
      ? {}
      : {
          find_additional_modules: true,
          rules: [{ type: "Text", globs: modules, fallthrough: false }],
        }),
  };
}

async function bundle(): Promise<void> {
  await lock();
  const release = await version();
  const { head, tag, commit: from } = identify(release, root);
  await rm(bundleDir, { recursive: true, force: true });
  await run(["bun", "run", "--filter", "@bricole/shell", "build"], root);
  await run(["bun", "run", "--filter", "@bricole/host", "build:wrapper"], root);

  const host = join(bundleDir, "host");
  const hostBase = await bundleWorker(join(root, "apps/host"), host);
  const assets = hostBase["assets"] as Wrangler;
  await cp(resolve(root, "apps/host", String(assets["directory"])), join(host, "assets"), {
    recursive: true,
  });
  await Bun.write(
    join(host, "wrangler.jsonc"),
    `${JSON.stringify({ ...hostBase, assets: { ...assets, directory: "assets" } }, null, 2)}\n`,
  );

  const identity = join(bundleDir, "identity");
  const identityBase = await bundleWorker(join(root, "apps/identity"), identity);
  await cp(join(root, "apps/identity/migrations"), join(identity, "migrations"), {
    recursive: true,
  });
  await Bun.write(join(identity, "wrangler.jsonc"), `${JSON.stringify(identityBase, null, 2)}\n`);

  const digests: Record<string, string> = {};
  for (const file of await files(bundleDir))
    digests[file] = new Bun.CryptoHasher("sha256")
      .update(await Bun.file(join(bundleDir, file)).bytes())
      .digest("hex");
  // A clean pack built the files of the commit identified before the build, unless HEAD moved.
  if (git(["rev-parse", "--verify", "HEAD"], root) !== head)
    throw new Error(`HEAD moved from ${head} during the pack; pack again.`);
  // The release is the operator's version, tagged host-v<version> (tools/release.ts).
  const manifest: Manifest = {
    version: release,
    tag,
    commit: from,
    files: digests,
    // Read at the commit identified before the build, after the copies, refused if HEAD moved or
    // a release source changed since. A changed checkout's surfaces are not in Git: it records none.
    ...(from.endsWith("-dirty") ? {} : { history: recordHistory(head, tag, root) }),
  };
  await mkdir(bundleDir, { recursive: true });
  await Bun.write(join(bundleDir, "release.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  console.error(
    `Bundled ${manifest.tag} (${from}) into ${relative(root, bundleDir)}: ${Object.keys(digests).length} files, ${manifest.history === undefined ? "no migration surfaces (changed checkout)" : `migration surfaces of ${manifest.history.releases.length} tagged release(s)`}.`,
  );
}

if (import.meta.main) await (Bun.argv.includes("--clean") ? clean() : bundle());
