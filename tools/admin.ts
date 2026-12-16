// `bun run admin <command>`: the operator's admin commands (`bricole-operator admin`)
// against a host this checkout runs, which has no operator file. BRICOLE_URL picks the host
// (default https://localhost:8787, as `bun run demo` serves it). The operator token comes from
// OPERATOR_TOKEN, or, for a localhost host, from apps/host/.dev.vars; it is never an argument.
// Everything else, the commands, their help, their errors and which hosts may take the token, is
// the operator package's.
import { join } from "node:path";

const root = join(import.meta.dir, "..");
// Passed on as typed: the operator refuses an address that masking would change, which parsing
// it here would hide, as a URL's `..` collapses a path that holds a token.
const address = process.env["BRICOLE_URL"] || "https://localhost:8787";
const loopback =
  URL.canParse(address) && ["localhost", "127.0.0.1"].includes(new URL(address).hostname);

async function devToken(): Promise<string | undefined> {
  if (!loopback) return undefined;
  const devVars = Bun.file(join(root, "apps", "host", ".dev.vars"));
  if (!(await devVars.exists())) return undefined;
  return (await devVars.text()).match(/^OPERATOR_TOKEN=(.*)$/m)?.[1]?.trim() || undefined;
}

const token = process.env["OPERATOR_TOKEN"] || (await devToken());
const child = Bun.spawn(
  ["bun", join(root, "packages", "operator", "src", "cli.ts"), "admin", ...process.argv.slice(2)],
  {
    env: {
      ...process.env,
      ...(token === undefined ? {} : { OPERATOR_TOKEN: token }),
      // The operator CLI obeys this URL only when started by this wrapper from a checkout, which
      // the script name says, so an ordinary `bricole-operator admin` keeps to its file's host.
      npm_lifecycle_event: "admin",
      BRICOLE_OPERATOR_ADMIN_URL: address,
    },
    stdio: ["inherit", "inherit", "inherit"],
  },
);
process.exit(await child.exited);
