import { expect, test } from "bun:test";
import type { ArtifactId, Digest } from "@bricole/protocol";
import { loaderId, type CodeIdentity, type RuntimeConfig } from "./loader-id";

const sha256 = async (text: string) => new Bun.CryptoHasher("sha256").update(text).digest("hex");

const artifact = "art_aaaaaaaaaaaaaaaaaaaaaaaaaa" as ArtifactId;
const digest = (n: number) => `sha256:${String(n).repeat(64).slice(0, 64)}` as Digest;
const code: CodeIdentity = {
  main: "server/index.js",
  modules: [
    { path: "server/index.js", digest: digest(1) },
    { path: "server/lib.js", digest: digest(2) },
  ],
  compatibilityDate: "2026-11-18",
  bindings: ["database", "live"],
};
const head: RuntimeConfig = { instance: "head", env: ["DB", "LIVE"], outbound: "none", limits: {} };
const id = (c: CodeIdentity | null, config = head, wrapper = "w1", art = artifact) =>
  loaderId(art, c, config, wrapper, sha256);

test("the ID names the artifact and one digest", async () => {
  expect(await id(code)).toMatch(/^art_a{26}:[0-9a-f]{64}$/);
});

test("the same code, config and wrapper give the same ID, whatever order lists them", async () => {
  const reordered: CodeIdentity = {
    ...code,
    modules: code.modules.toReversed(),
    bindings: ["live", "database"],
  };
  expect(await id(reordered)).toBe(await id(code));
  expect(await id(code, { ...head, env: ["LIVE", "DB"] })).toBe(await id(code));
});

test("anything the loader receives changes the ID", async () => {
  const base = await id(code);
  const changed: CodeIdentity[] = [
    { ...code, main: "server/lib.js" },
    { ...code, modules: [code.modules[0]!, { path: "server/lib.js", digest: digest(3) }] },
    { ...code, compatibilityDate: "2026-11-19" },
    { ...code, bindings: ["database"] },
  ];
  for (const variant of changed) expect(await id(variant)).not.toBe(base);
  expect(await id(code, { ...head, instance: "candidate" })).not.toBe(base);
  expect(await id(code, { ...head, limits: { cpuMs: 2000 } })).not.toBe(base);
  expect(await id(code, head, "w2")).not.toBe(base);
  expect(await id(null)).not.toBe(base);
});

test("two artifacts with identical bundles load apart", async () => {
  const other = "art_bbbbbbbbbbbbbbbbbbbbbbbbbb" as ArtifactId;
  expect((await id(code, head, "w1", other)).split(":")[1]).toBe((await id(code)).split(":")[1]);
  expect(await id(code, head, "w1", other)).not.toBe(await id(code));
});
