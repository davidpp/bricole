import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { verifyBundle } from "./release";

const sha256 = (text: string) => new Bun.CryptoHasher("sha256").update(text).digest("hex");

test("a bundle passes only with exactly the files release.json lists, each with its bytes", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bricole-operator-bundle-test-"));
  try {
    const migration = "CREATE TABLE fictional (id TEXT);\n";
    await Bun.write(join(dir, "identity/migrations/0001_auth.sql"), migration);
    await Bun.write(
      join(dir, "release.json"),
      JSON.stringify({
        version: "0.1.0",
        tag: "host-v0.1.0",
        commit: "0000000000000000000000000000000000000000",
        files: { "identity/migrations/0001_auth.sql": sha256(migration) },
      }),
    );
    expect((await verifyBundle(dir)).tag).toBe("host-v0.1.0");

    // An added migration leaves every listed digest intact, and is still refused.
    await Bun.write(join(dir, "identity/migrations/0002_extra.sql"), "DROP TABLE fictional;\n");
    await expect(verifyBundle(dir)).rejects.toThrow("(identity/migrations/0002_extra.sql)");
    await rm(join(dir, "identity/migrations/0002_extra.sql"));

    await Bun.write(join(dir, "identity/migrations/0001_auth.sql"), "DROP TABLE fictional;\n");
    await expect(verifyBundle(dir)).rejects.toThrow("(identity/migrations/0001_auth.sql)");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
