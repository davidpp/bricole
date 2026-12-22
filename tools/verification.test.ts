import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { scripts } from "../package.json";

test("CI and release require the same verification before packaging a release", async () => {
  for (const [workflow, job] of [
    ["ci", "check"],
    ["release", "release"],
  ] as const) {
    const file = Bun.file(resolve(import.meta.dir, "../.github/workflows", workflow + ".yml"));
    const parsed: unknown = Bun.YAML.parse(await file.text());
    const steps = ["jobs", job, "steps"].reduce<unknown>((value, key) => {
      if (typeof value !== "object" || value === null)
        throw new Error("Missing workflow field: " + key);
      return Reflect.get(value, key);
    }, parsed);
    if (!Array.isArray(steps)) throw new Error("Missing workflow steps");
    const verify = steps.findIndex((step: unknown) =>
      isDeepStrictEqual(step, { run: "bun run verify" }),
    );
    expect(verify).toBeGreaterThanOrEqual(0);
    if (workflow === "release") {
      const release = steps.findIndex((step: unknown) =>
        isDeepStrictEqual(step, { run: 'bun run release:verify "$RELEASE_TAG" --out release' }),
      );
      expect(release).toBeGreaterThan(verify);
    }
  }
});

test("verification requires every local security proof and stops on failure", () => {
  const steps = scripts.verify.split(" && ");
  expect(steps).toContain("bun run proof:security");
  expect(steps).toContain("bun run proof --complete");
  const proofs = scripts["proof:security"].split(" && ");
  for (const name of ["managed", "organization", "google", "promotion"])
    expect(proofs).toContain("bun tools/proof-" + name + ".ts");
});
