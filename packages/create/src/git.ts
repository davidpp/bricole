import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Failure, shown, type Source } from "./args";
import { withoutUrlSecrets } from "./typed.generated";

/** A sparse checkout of one commit, in a temporary directory removed when `use` settles. */
export type Checkout = {
  readonly dir: string;
  /** The commit the ref resolved to. */
  readonly commit: string;
  /** Adds folders to the checkout, fetching only their files. */
  readonly add: (...paths: string[]) => Promise<void>;
};

/** git's own reason, its first `fatal:` or `error:` line, without any URL's secrets. */
function reason(stderr: string): string {
  const lines = stderr.trim().split("\n");
  const said = lines.find((line) => /^(fatal|error): /.test(line)) ?? lines.at(-1) ?? "";
  return withoutUrlSecrets(said.replace(/^(fatal|error): /, "")).replace(/\.$/, "");
}

async function git(source: Source, cwd: string, ...args: string[]): Promise<string> {
  let child;
  try {
    child = Bun.spawn(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  } catch {
    throw new Failure("Reading templates from a repository needs git, and git is not installed.");
  }
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) {
    const repository = shown(source.repository, "<dir>");
    const ref = shown(source.ref, "--ref");
    const detail = reason(
      err.replaceAll(source.repository, () => repository).replaceAll(source.ref, () => ref),
    );
    throw new Failure(`Could not read ${repository} at ${ref}: ${detail}.`);
  }
  return out.trim();
}

/**
 * Fetches `source` at its ref, one commit deep and without blobs where the server allows it, checks
 * out only templates/index.json, and runs `use` on it. Git does the fetching, so the person's own
 * credential helper or SSH key reaches a private repository; no token passes through here.
 */
export async function withCheckout<T>(
  source: Source,
  use: (checkout: Checkout) => Promise<T>,
): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "create-bricole-"));
  const run = (...args: string[]) => git(source, dir, ...args);
  try {
    await run("init", "--quiet");
    await run("remote", "add", "origin", source.repository);
    await run(
      "fetch",
      "--quiet",
      "--depth=1",
      "--filter=blob:none",
      "--no-tags",
      "origin",
      source.ref,
    );
    const commit = await run("rev-parse", "--verify", "FETCH_HEAD^{commit}");
    await run("sparse-checkout", "set", "--no-cone", "/templates/index.json");
    await run("-c", "advice.detachedHead=false", "checkout", "--quiet", commit);
    const add = async (...paths: string[]) => {
      await run("sparse-checkout", "add", ...paths.map((path) => `/${path}/`));
    };
    return await use({ dir, commit, add });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
