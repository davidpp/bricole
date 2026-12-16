import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  bundleProblems,
  exactVersion,
  git,
  identify,
  isReleaseRef,
  parseReleaseTag,
  readBundle,
  releaseProblems,
  sameRelease,
  withoutGitVariables,
} from "./release-identity";

test("the tag grammar reads releases, describe forms and bare commits, each optionally dirty", () => {
  expect(parseReleaseTag("host-v1.2.3")).toEqual({
    version: [1, 2, 3],
    after: false,
    dirty: false,
  });
  expect(parseReleaseTag("host-v1.2.3-4-gabcdef0")).toEqual({
    version: [1, 2, 3],
    after: true,
    dirty: false,
  });
  expect(parseReleaseTag("host-v1.2.3-4-gabcdef0-dirty")).toEqual({
    version: [1, 2, 3],
    after: true,
    dirty: true,
  });
  expect(parseReleaseTag("abcdef0-dirty")).toEqual({
    version: undefined,
    after: false,
    dirty: true,
  });
  for (const tag of ["host-v1.2", "sdk-v1.2.3", "host-v1.2.3-dirty-dirty", "abc", undefined])
    expect(parseReleaseTag(tag)).toBeUndefined();
  expect(isReleaseRef("host-v1.2.3-4-gabcdef0")).toBe(true);
  expect(isReleaseRef("abcdef0")).toBe(true);
  expect(isReleaseRef("host-v1.2.3-dirty")).toBe(false);
  expect(exactVersion("create-bricole-v0.1.0", "create-bricole")).toBe("0.1.0");
  expect(exactVersion("host-v0.1.0-1-gabcdef0", "host")).toBeUndefined();
});

/** A repository with one commit holding a release source and a file outside them. */
async function repo() {
  const dir = await mkdtemp(join(tmpdir(), "operator-identity-"));
  const run = (...args: string[]) => {
    const output = git(args, dir);
    if (output === undefined) throw new Error(`git ${args.join(" ")} failed`);
    return output;
  };
  const write = async (path: string, content: string) => {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), content);
  };
  run("init", "-q");
  await write("packages/operator/package.json", "{}\n");
  await write("notes/readme.md", "fictional\n");
  run("add", ".");
  run(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.com",
    "-c",
    "commit.gpgSign=false",
    "commit",
    "-qm",
    "one",
  );
  return { dir, run, write };
}

test("-dirty comes from the release sources only, on the tag and the commit alike", async () => {
  const { dir, run, write } = await repo();
  try {
    const head = run("rev-parse", "HEAD");
    const short = run("rev-parse", "--short", "HEAD");
    expect(identify("0.1.0", dir)).toEqual({ head, tag: short, commit: head, clean: true });
    run("tag", "host-v0.1.0");
    expect(identify("0.1.0", dir).tag).toBe("host-v0.1.0");
    // Another version's tag on HEAD is no release of this version.
    expect(identify("0.2.0", dir).tag).toBe(`host-v0.1.0-0-g${short}`);

    await write("notes/readme.md", "an edit outside the release sources\n");
    expect(identify("0.1.0", dir)).toEqual({ head, tag: "host-v0.1.0", commit: head, clean: true });

    await write("packages/operator/package.json", '{ "edited": true }\n');
    const dirty = identify("0.1.0", dir);
    expect(dirty).toEqual({
      head,
      tag: `host-v0.1.0-0-g${short}-dirty`,
      commit: `${head}-dirty`,
      clean: false,
    });
    expect(parseReleaseTag(dirty.tag)?.dirty).toBe(true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

const sha256 = (text: string) => new Bun.CryptoHasher("sha256").update(text).digest("hex");

test("a bundle is published only as the tagged, clean release on HEAD with exactly its files", async () => {
  const { dir, run } = await repo();
  const bundle = await mkdtemp(join(tmpdir(), "operator-identity-bundle-"));
  try {
    const head = run("rev-parse", "HEAD");
    const worker = "export default {};\n";
    const manifest = (tag: string, commit = head) =>
      Bun.write(
        join(bundle, "release.json"),
        JSON.stringify({
          version: "0.1.0",
          tag,
          commit,
          files: { "host/worker/index.js": sha256(worker) },
        }),
      );
    await Bun.write(join(bundle, "host/worker/index.js"), worker);

    // A pack with no tag on HEAD records a describe tag and is refused.
    await manifest(run("rev-parse", "--short", "HEAD"));
    expect(await releaseProblems(bundle, "0.1.0", dir)).toEqual([
      `it is ${run("rev-parse", "--short", "HEAD")} at 0.1.0, not host-v0.1.0`,
      "HEAD does not carry host-v0.1.0",
    ]);

    run("tag", "host-v0.1.0");
    await manifest("host-v0.1.0");
    expect(await releaseProblems(bundle, "0.1.0", dir)).toEqual([]);

    await manifest("host-v0.1.0", `${head}-dirty`);
    expect(await releaseProblems(bundle, "0.1.0", dir)).toEqual([
      `it was built from ${head}-dirty, not HEAD (${head})`,
    ]);

    await manifest("host-v0.1.0");
    await Bun.write(join(bundle, "identity/migrations/0002_extra.sql"), "DROP TABLE fictional;\n");
    expect((await readBundle(bundle)).changed).toEqual(["identity/migrations/0002_extra.sql"]);
    expect(await releaseProblems(bundle, "0.1.0", dir)).toEqual([
      "its files do not match its release.json (identity/migrations/0002_extra.sql)",
    ]);
  } finally {
    await rm(dir, { recursive: true, force: true });
    await rm(bundle, { recursive: true, force: true });
  }
});

test("a describe tag zero commits after a release is that release", () => {
  expect(parseReleaseTag("host-v0.1.0-0-gabcdef0")?.after).toBe(false);
  expect(sameRelease("host-v0.1.0-0-gabcdef0", "host-v0.1.0")).toBe(true);
  expect(sameRelease("host-v0.1.0", "host-v0.1.0-0-g1234567")).toBe(true);
  expect(sameRelease("host-v0.1.0-1-gabcdef0", "host-v0.1.0")).toBe(false);
  expect(sameRelease("host-v0.1.0-0-gabcdef0-dirty", "host-v0.1.0")).toBe(false);
  expect(sameRelease(undefined, undefined)).toBe(false);
});

test("a child's Git loses the hook's variables and keeps the rest", () => {
  expect(
    withoutGitVariables({ GIT_DIR: "/x", GIT_INDEX_FILE: "/x/index", PATH: "/bin", HOME: "/h" }),
  ).toEqual({ PATH: "/bin", HOME: "/h" });
});

test("a release.json path that is not literal and normal is refused, whichever way it differs", async () => {
  const bundle = await mkdtemp(join(tmpdir(), "operator-identity-paths-"));
  try {
    const worker = "export default {};\n";
    await Bun.write(join(bundle, "host/worker/index.js"), worker);
    const listing = async (files: Record<string, string>) => {
      await Bun.write(
        join(bundle, "release.json"),
        JSON.stringify({ version: "0.1.0", tag: "abcdef0", commit: "abcdef0", files }),
      );
      return (await readBundle(bundle)).changed;
    };
    expect(await listing({ "host/worker/index.js": sha256(worker) })).toEqual([]);
    for (const path of [
      "./host/worker/index.js",
      "host/worker/../worker/index.js",
      "host//worker/index.js",
    ])
      expect(await listing({ [path]: sha256(worker) })).toEqual(["host/worker/index.js", path]);
    // The same file listed twice under two spellings.
    expect(
      await listing({
        "host/worker/index.js": sha256(worker),
        "host/./worker/index.js": sha256(worker),
      }),
    ).toEqual(["host/./worker/index.js"]);
    // A listed name differing only in case, which a case-insensitive disk would open.
    expect(await listing({ "host/worker/INDEX.js": sha256(worker) })).toEqual([
      "host/worker/index.js",
      "host/worker/INDEX.js",
    ]);
    expect(
      await listing({ "../outside.js": sha256(worker), "host/worker/index.js": sha256(worker) }),
    ).toEqual(["../outside.js"]);
  } finally {
    await rm(bundle, { recursive: true, force: true });
  }
});

test("the pack check accepts what publish accepts as a release, and otherwise only a development build of HEAD", async () => {
  const { dir, run, write } = await repo();
  const bundle = await mkdtemp(join(tmpdir(), "operator-identity-pack-"));
  try {
    const head = run("rev-parse", "HEAD");
    const short = run("rev-parse", "--short", "HEAD");
    const worker = "export default {};\n";
    await Bun.write(join(bundle, "host/worker/index.js"), worker);
    const check = async (tag: string, commit: string) => {
      await Bun.write(
        join(bundle, "release.json"),
        JSON.stringify({
          version: "0.1.0",
          tag,
          commit,
          files: { "host/worker/index.js": sha256(worker) },
        }),
      );
      return bundleProblems(bundle, "0.1.0", false, dir);
    };
    expect(await check(short, head)).toEqual([]);
    expect(await check(`${short}-dirty`, `${head}-dirty`)).toEqual([]);
    expect(await check(`${short}-dirty`, head)).toEqual([
      `it was built from ${head}, not ${head}-dirty`,
    ]);
    expect(await check("not-a-tag", head)).toEqual(["its tag not-a-tag is no development build's"]);
    expect(await check("host-v0.0.9", head)).toEqual([
      "its tag host-v0.0.9 is no development build's",
    ]);
    // The release's own tag, untagged HEAD: what publish refuses, the pack check refuses.
    expect(await check("host-v0.1.0", head)).toEqual(["HEAD does not carry host-v0.1.0"]);
    run("tag", "host-v0.1.0");
    expect(await check("host-v0.1.0", head)).toEqual([]);
    await write("packages/operator/package.json", '{ "moved": true }\n');
    run("add", ".");
    run(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "-c",
      "commit.gpgSign=false",
      "commit",
      "-qm",
      "two",
    );
    expect(await check("host-v0.1.0", head)).toEqual([
      "HEAD does not carry host-v0.1.0",
      `it was built from ${head}, not HEAD (${run("rev-parse", "HEAD")})`,
    ]);
  } finally {
    await rm(dir, { recursive: true, force: true });
    await rm(bundle, { recursive: true, force: true });
  }
});

test("a pack's commit fits the tag grammar whatever core.abbrev says", async () => {
  const { dir, run } = await repo();
  try {
    run("config", "core.abbrev", "6");
    const untagged = identify("0.1.0", dir).tag;
    expect(untagged).toHaveLength(7);
    expect(parseReleaseTag(untagged)).toBeDefined();
    run("tag", "host-v0.0.9");
    const described = identify("0.1.0", dir).tag;
    expect(described).toMatch(/^host-v0\.0\.9-0-g[0-9a-f]{7}$/);
    expect(parseReleaseTag(described)).toBeDefined();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
