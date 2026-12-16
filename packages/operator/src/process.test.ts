import { expect, test } from "bun:test";
import { join } from "node:path";
import { secretNames } from "./config";
import { spawn, spawnSync, withoutSecretNames } from "./process";
import { runWrangler } from "./wrangler";

// Fictional values, set in a real child's environment; the child reports which names it sees,
// never their values.
const fictional = Object.fromEntries(secretNames.map((name) => [name, `fictional-${name}`]));
const report = [
  "bun",
  "-e",
  `console.log(JSON.stringify(Object.keys(process.env).filter((k) => k === "KEEP" || ${JSON.stringify(secretNames)}.includes(k))))`,
];

test("withoutSecretNames drops every secret's name and unset values, and keeps the rest", () => {
  expect(withoutSecretNames({ ...fictional, PATH: "/bin", KEEP: "1", UNSET: undefined })).toEqual({
    PATH: "/bin",
    KEEP: "1",
  });
});

test("a real child started with spawn does not see a secret name, given or inherited", async () => {
  const given = spawn(report, { env: { ...process.env, ...fictional, KEEP: "1" } });
  expect(JSON.parse(await new Response(given.stdout).text())).toEqual(["KEEP"]);
  await given.exited;

  Object.assign(process.env, fictional, { KEEP: "1" });
  try {
    const inherited = spawn(report);
    expect(JSON.parse(await new Response(inherited.stdout).text())).toEqual(["KEEP"]);
    await inherited.exited;
    const sync = spawnSync(report);
    expect(JSON.parse(sync.stdout.toString())).toEqual(["KEEP"]);
  } finally {
    for (const name of [...secretNames, "KEEP"]) delete process.env[name];
  }
});

test("the pinned Wrangler runs, login's and the pass-through's way, with a secret in the shell", async () => {
  Object.assign(process.env, fictional);
  try {
    // `login` has no account; the pass-through has one. Both inherit stdin and the shell.
    for (const options of [{}, { account: "0123456789abcdef0123456789abcdef" }]) {
      const { code, output } = await runWrangler(["--version"], { ...options, quiet: true });
      expect(code).toBe(0);
      expect(output).not.toContain("fictional-");
    }
  } finally {
    for (const name of secretNames) delete process.env[name];
  }
});

test("no file in src/ starts a child except through process.ts", async () => {
  const offenders: string[] = [];
  for await (const path of new Bun.Glob("**/*.ts").scan({ cwd: import.meta.dir })) {
    if (path === "process.ts" || path.endsWith(".test.ts")) continue;
    const text = await Bun.file(join(import.meta.dir, path)).text();
    if (/Bun\.(spawn|spawnSync|\$)\b|child_process|from "bun"/.test(text)) offenders.push(path);
  }
  expect(offenders).toEqual([]);
});
