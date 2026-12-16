// The operator package may not import @bricole/protocol, so it keeps its own copies of the actor
// and connection ID forms and the host roles (packages/operator/src/args.ts). This holds them to
// the protocol's through the operator's real command line: a value the protocol accepts gets past
// parsing to the missing token, and one it refuses is refused as malformed.
import { ActorId, ConnectionId, HostRole } from "@bricole/protocol";
import { expect, test } from "bun:test";
import { join } from "node:path";

const cli = join(import.meta.dir, "..", "packages", "operator", "src", "cli.ts");
const env = Object.fromEntries(
  Object.entries(process.env).filter(
    ([name]) =>
      !["OPERATOR_TOKEN", "BRICOLE_OPERATOR_ADMIN_URL", "npm_lifecycle_event"].includes(name),
  ),
);

/** Whether the operator CLI parsed `args`: it then stops at the missing OPERATOR_TOKEN. */
async function parses(...args: string[]): Promise<boolean> {
  const child = Bun.spawn(["bun", cli, "admin", ...args], { env, stdout: "pipe", stderr: "pipe" });
  const [stderr, code] = await Promise.all([new Response(child.stderr).text(), child.exited]);
  expect(code).toBe(2);
  return stderr.startsWith("OPERATOR_TOKEN is not set");
}

const actor = "act_aaaaaaaaaaaaaaaaaaaaaaaaaa";

test("the operator's actor and connection IDs and host roles are the protocol's", async () => {
  for (const id of [
    actor,
    "act_234567abcdefghijklmnopqr",
    "act_aaaa",
    "act_AAAAAAAAAAAAAAAAAAAAAAAAAA",
    "act_11111111111111111111111111",
    "con_aaaaaaaaaaaaaaaaaaaaaaaaaa",
  ])
    expect(await parses("token", id)).toBe(ActorId.safeParse(id).success);
  for (const id of ["con_aaaaaaaaaaaaaaaaaaaaaaaaaa", "con_aaaa", "act_aaaaaaaaaaaaaaaaaaaaaaaaaa"])
    expect(await parses("revoke", actor, "--connection", id)).toBe(
      ConnectionId.safeParse(id).success,
    );
  for (const role of [...HostRole.options, "owner"])
    expect(await parses("role", actor, "--role", role)).toBe(HostRole.safeParse(role).success);
}, 30_000);

test("bun run admin passes BRICOLE_URL to the operator as typed, so its refusal sees what was typed", async () => {
  for (const url of [
    "https://localhost/pat_fictional/../",
    "https://user:two words@localhost:8797",
  ]) {
    const child = Bun.spawn(["bun", join(import.meta.dir, "admin.ts"), "actor", "list"], {
      env: { ...env, BRICOLE_URL: url, OPERATOR_TOKEN: "fictional-operator-token" },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stderr, code] = await Promise.all([new Response(child.stderr).text(), child.exited]);
    expect({ url, code }).toEqual({ url, code: 2 });
    expect(stderr).toStartWith("BRICOLE_URL ");
    expect(stderr).not.toMatch(/pat_|two words|fictional-operator-token/);
  }
}, 30_000);
