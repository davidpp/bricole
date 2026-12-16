import { expect, test } from "bun:test";
import { access, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseConfig } from "../config";
import { shown } from "../program";
import { lock } from "./index";

test("a second lock attempt names the existing lock and still masks the operator file's parent", async () => {
  const config = parseConfig(
    await Bun.file(join(import.meta.dir, "../../bricole.example.jsonc")).text(),
  );
  const parent = await mkdtemp(join(tmpdir(), "a".repeat(40)));
  const dir = join(parent, ".bricole-operator");
  try {
    const unlock = await lock(config, dir);
    const name = `${config.account}-${config.worker}.lock`;
    await access(join(dir, name));
    expect(shown(dir)).toContain("(hidden)");
    await expect(lock(config, dir)).rejects.toThrow(
      `holds ${join(shown(dir), name)} (process ${process.pid})`,
    );
    await unlock();
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
});
