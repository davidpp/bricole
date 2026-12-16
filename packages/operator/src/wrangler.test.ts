import { afterAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertPinned, wranglerConfigs, wranglerEnv } from "./wrangler";

const account = "0123456789abcdef0123456789abcdef";
const other = "fedcba9876543210fedcba9876543210";
const dir = await mkdtemp(join(tmpdir(), "bricole-operator-pin-"));
afterAll(() => rm(dir, { recursive: true, force: true }));

async function folder(name: string, files: Record<string, string>): Promise<string> {
  const at = join(dir, name);
  for (const [path, text] of Object.entries(files)) {
    await mkdir(join(at, path, ".."), { recursive: true });
    await Bun.write(join(at, path), text);
  }
  return at;
}

test("every Wrangler call carries the file's account, and an inherited other account is refused", () => {
  expect(wranglerEnv(account, { PATH: "/bin" })).toEqual({
    CLOUDFLARE_ACCOUNT_ID: account,
    PATH: "/bin",
  });
  expect(wranglerEnv(account, { CLOUDFLARE_ACCOUNT_ID: account.toUpperCase() })).toEqual({
    CLOUDFLARE_ACCOUNT_ID: account,
  });
  expect(() => wranglerEnv(account, { CLOUDFLARE_ACCOUNT_ID: other })).toThrow(
    "another account than the file's",
  );
});

test("a configuration Wrangler would read may not name another account", async () => {
  const at = await folder("found", {
    "wrangler.jsonc": `{ "name": "x", // comment\n "account_id": "${other}" }`,
    "same.json": `{ "name": "x", "account_id": "${account}" }`,
    "none.toml": `name = "x"`,
    "env.toml": `name = "x"\n[env.staging]\naccount_id = "${other}"`,
    "sub/script.js": "",
  });
  // Found upward from the working directory, from --cwd, or from a script's folder.
  await expect(assertPinned(["secret", "list"], join(at, "sub"), account)).rejects.toThrow(
    `sets account_id ${other}`,
  );
  await expect(assertPinned(["secret", "list", "--cwd", at], dir, account)).rejects.toThrow(
    "sets account_id",
  );
  await expect(assertPinned(["deploy", join(at, "sub/script.js")], dir, account)).rejects.toThrow(
    "sets account_id",
  );
  // Named with -c: the named file alone counts, in every environment.
  expect(await wranglerConfigs(["-c", "same.json"], at)).toEqual([join(at, "same.json")]);
  await assertPinned(["-c", "same.json", "secret", "list"], at, account);
  await assertPinned(["--config=none.toml", "secret", "list"], at, account);
  await expect(assertPinned(["-c", "env.toml"], at, account)).rejects.toThrow("sets account_id");
});

test("a .wrangler/deploy/config.json redirect is followed", async () => {
  const at = await folder("redirect", {
    ".wrangler/deploy/config.json": `{ "configPath": "../../dist/wrangler.json" }`,
    "dist/wrangler.json": `{ "name": "x", "account_id": "${other}" }`,
  });
  expect(await wranglerConfigs([], at)).toEqual([join(at, "dist/wrangler.json")]);
  await expect(assertPinned([], at, account)).rejects.toThrow("sets account_id");
});

test("--temporary, Wrangler's preview account, is refused", async () => {
  await expect(
    assertPinned(
      ["d1", "execute", "DB", "--temporary", "--command", "pat_fictional"],
      dir,
      account,
      "operator wrangler --",
    ),
  ).rejects.toMatchObject({ try: null });
  await expect(assertPinned(["deploy", "--temporary"], dir, account)).rejects.toThrow(
    "--temporary selects a preview account",
  );
});
