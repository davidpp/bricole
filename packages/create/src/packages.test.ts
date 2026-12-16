import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Failure, UsageError, program } from "./args";
import { readTarballs } from "./packages";

async function inTemp(use: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "create-bricole-"));
  try {
    await use(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const tarball = (path: string, name: string) =>
  Bun.Archive.write(
    path,
    { "package/package.json": JSON.stringify({ name, version: "0.1.0" }) },
    { compress: "gzip" },
  );

test("tarballs are found by the name inside them, whatever their file is called", () =>
  inTemp(async (dir) => {
    await tarball(join(dir, "anything.tgz"), "@fictional/sdk");
    await tarball(join(dir, "fictional-cli-0.1.0-abc.tgz"), "fictional-cli");
    await Bun.write(join(dir, "notes.txt"), "not a tarball");
    expect(await readTarballs(dir, "/", [])).toEqual(
      new Map([
        ["@fictional/sdk", join(dir, "anything.tgz")],
        ["fictional-cli", join(dir, "fictional-cli-0.1.0-abc.tgz")],
      ]),
    );
  }));

test("two tarballs of one package are refused, and the older one is named for removal", () =>
  inTemp(async (dir) => {
    await mkdir(join(dir, "packed"));
    await tarball(join(dir, "packed/sdk-old.tgz"), "@fictional/sdk");
    await tarball(join(dir, "packed/sdk-new.tgz"), "@fictional/sdk");
    await utimes(join(dir, "packed/sdk-old.tgz"), new Date(2026, 0, 1), new Date(2026, 0, 1));
    const argv = ["my-app", "--packages", "packed"];
    const refused = await readTarballs("packed", dir, argv).catch((error) => error);
    expect(refused).toBeInstanceOf(Failure);
    expect(refused.message).toBe(
      "--packages packed holds two tarballs of @fictional/sdk, sdk-new.tgz and sdk-old.tgz; keep only the one you mean.",
    );
    expect(refused.fix).toBe(`rm packed/sdk-old.tgz && ${program} my-app --packages packed`);
  }));

test("a folder with no tarballs, or no folder, is a usage error", () =>
  inTemp(async (dir) => {
    await expect(readTarballs(dir, "/", [])).rejects.toBeInstanceOf(UsageError);
    await expect(readTarballs(join(dir, "absent"), "/", [])).rejects.toThrow("is not a folder");
  }));
