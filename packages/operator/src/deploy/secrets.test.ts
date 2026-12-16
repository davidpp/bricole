import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parseConfig } from "../config";
import type { Plan } from "./plan";
import {
  announce,
  generateSecret,
  resolveSecrets,
  secretsPrefix,
  sweepFolders,
  withSecretsFile,
} from "./secrets";

const scratch = () => mkdtempSync(join(tmpdir(), "bricole-operator-test-"));

test("a generated secret is 32 random bytes in 43 base64url characters, which the host accepts", () => {
  const a = generateSecret();
  expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(generateSecret()).not.toBe(a);
});

test("the secrets file is private JSON in a private folder, deleted when the deploy returns or throws", async () => {
  const parent = scratch();
  try {
    let seen = "";
    await withSecretsFile(
      { OPERATOR_TOKEN: "fictional-token" },
      async (path) => {
        seen = path;
        expect(dirname(path).startsWith(join(parent, `${secretsPrefix}${process.pid}-`))).toBe(
          true,
        );
        expect(statSync(dirname(path)).mode & 0o777).toBe(0o700);
        expect(statSync(path).mode & 0o777).toBe(0o600);
        expect(await Bun.file(path).json()).toEqual({ OPERATOR_TOKEN: "fictional-token" });
      },
      parent,
    );
    expect(existsSync(dirname(seen))).toBe(false);

    await expect(
      withSecretsFile(
        { A: "b" },
        async (path) => {
          seen = path;
          throw new Error("deploy failed");
        },
        parent,
      ),
    ).rejects.toThrow("deploy failed");
    expect(existsSync(dirname(seen))).toBe(false);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

test.each([secretsPrefix, "run-"])(
  "sweep deletes dead %s folders and preserves live and PID-less folders",
  async (prefix) => {
    const parent = scratch();
    // No process has this ID: Linux and macOS cap process IDs far below it.
    const dead = `${prefix}2147483646-abc`;
    const live = `${prefix}${process.pid}-abc`;
    try {
      for (const name of [dead, live, `${prefix}noid`, "unrelated"]) mkdirSync(join(parent, name));
      expect(await sweepFolders(parent, prefix)).toEqual([dead]);
      expect(existsSync(join(parent, dead))).toBe(false);
      expect(existsSync(join(parent, `${prefix}noid`))).toBe(true);
      expect(existsSync(join(parent, live))).toBe(true);
      expect(existsSync(join(parent, "unrelated"))).toBe(true);
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  },
);

const example = parseConfig(
  await Bun.file(join(import.meta.dir, "..", "..", "bricole.example.jsonc")).text(),
);

test("the printed token and setup code are the values uploaded, and the code never shares the URL's line", () => {
  const plan: Plan = {
    refusals: [],
    warnings: [],
    steps: [
      {
        kind: "deploy",
        role: "identity",
        worker: "bricole-identity",
        secrets: [{ name: "AUTH_SECRET", need: { from: "generated" }, reason: "first deploy" }],
      },
      {
        kind: "deploy",
        role: "host",
        worker: "bricole",
        secrets: [
          { name: "OPERATOR_TOKEN", need: { from: "generated" }, reason: "first deploy" },
          { name: "SETUP_CODE", need: { from: "generated", once: true }, reason: "first deploy" },
        ],
      },
    ],
  };
  const uploads = resolveSecrets(plan, example, {});
  const host = uploads.get("host") ?? {};
  const identity = uploads.get("identity") ?? {};
  const values = [identity["AUTH_SECRET"], host["OPERATOR_TOKEN"], host["SETUP_CODE"]];
  expect(new Set(values).size).toBe(3);

  const lines = announce(host, "bricole.example.com");
  expect(lines).toEqual([
    `OPERATOR_TOKEN (shown once, keep it): ${host["OPERATOR_TOKEN"]}`,
    "Claim the host as its first admin: https://bricole.example.com/setup",
    `Setup code: ${host["SETUP_CODE"]}`,
  ]);
  // AUTH_SECRET is never printed.
  expect(lines.join("\n")).not.toContain(identity["AUTH_SECRET"] ?? "absent");
  // An upgrade uploads neither, so prints nothing.
  expect(announce({}, "bricole.example.com")).toEqual([]);
});

test("an operator-supplied secret comes from the environment, and its absence stops the deploy", () => {
  const plan: Plan = {
    refusals: [],
    warnings: [],
    steps: [
      {
        kind: "deploy",
        role: "identity",
        worker: "bricole-identity",
        secrets: [{ name: "OIDC_CLIENT_SECRET", need: { from: "environment" }, reason: "missing" }],
      },
    ],
  };
  expect(
    resolveSecrets(plan, example, { OIDC_CLIENT_SECRET: "fictional" }).get("identity"),
  ).toEqual({ OIDC_CLIENT_SECRET: "fictional" });
  expect(() => resolveSecrets(plan, example, {})).toThrow("no longer set");
});
