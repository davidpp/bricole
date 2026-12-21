// Every help text: the short help fits one screen, and each command's help says what
// it does, its flags one per line and an example or two. `p` is the name the reader types.
import { adminProgram } from "./program";

export const commandNames = [
  "init",
  "check",
  "plan",
  "deploy",
  "login",
  "wrangler",
  "admin",
  "help",
] as const;
export type CommandName = (typeof commandNames)[number];

export function shortHelp(p: string): string {
  return `Usage: ${p} <command> [options]

Install, check and upgrade one Bricole host, described by a bricole.jsonc file.

Commands:
  init [<file>]                         Write a starter bricole.jsonc
  check [--config <file>]               Validate the file and build everything locally, touching no account
  login                                 Sign in to Cloudflare with the pinned Wrangler
  plan [--config <file>]                Compare the file and release with the Cloudflare account
  deploy [--config <file>]              Upgrade the host, or install it with --new
  wrangler [--config <file>] -- <args>  Run the pinned Wrangler against the file's account
  admin <command> [--config <file>]     Manage people with the operator token
  help [<command>]                      Show a command's help

Options:
  -h, --help           Show help
  -v, --version        Show the version
  --json               With --version, print it as one JSON document

Environment:
  OPERATOR_TOKEN       Read by admin
  OIDC_CLIENT_SECRET, CLOUDFLARE_ANALYTICS_TOKEN
                       Plan checks availability. Deploy reads required values.

Run ${p} <command> --help for details.`;
}

function admin(a: string): string {
  // The checkout's wrapper (tools/admin.ts) names the host itself and has no operator file.
  const wrapper = a === "bun run admin";
  const intro = wrapper
    ? `Break-glass commands over a host's /admin/ routes. The host is BRICOLE_URL (default
https://localhost:8787; http only to localhost), and the token OPERATOR_TOKEN, or for localhost
apps/host/.dev.vars.`
    : `Break-glass commands over the host's /admin/ routes. The host is the one in the operator
file, and the token is OPERATOR_TOKEN, which deploy --new printed. Day to day, admins
manage people in the host's own pages.`;
  const flags = wrapper
    ? ""
    : `
Options:
  --config <file>      The operator file naming the host (default: ./bricole.jsonc)
`;
  return `Usage: ${a} <command>${wrapper ? "" : " [--config <file>]"}

${intro}

Commands:
  actor list                        List every actor, oldest first, with its host role
  actor add <label> [--can-create]  Create an actor, a member, or a creator with --can-create
  role <act_…> --role <role>        Set a host role: member, creator or admin
  token <act_…>                     Issue an agent token, shown once
  connections <act_…>               List the connections an actor's consents made
  revoke <act_…> [--connection <con_…>]
                                    Revoke one connection, or every one the actor holds
  disable <act_…>                   Revoke an actor's access and refuse its sign-in
  enable <act_…>                    Let a disabled actor sign in again
${flags}
Examples:
  ${a} actor list
  ${a} role act_aaaaaaaaaaaaaaaaaaaaaaaaaa --role admin`;
}

export function commandHelp(command: CommandName, p: string): string {
  switch (command) {
    case "init":
      return `Usage: ${p} init [<file>] [--sign-in email|oidc|access]

Writes a commented operator file, ./bricole.jsonc unless you name another, whose values are
fictional until you replace them. It never overwrites a file and touches no account. On a
terminal it asks how people sign in; elsewhere it uses --sign-in, or email.

Options:
  --sign-in <provider>   email (a code mailed to each person), oidc (your OpenID Connect
                         provider) or access (Cloudflare Access)

Examples:
  ${p} init
  ${p} init hosts/staging.jsonc --sign-in oidc`;
    case "check":
      return `Usage: ${p} check [--config <file>] [--diff <wrangler file>]

Validates the operator file, builds the shell and the facet wrapper when run from a checkout
(an installed package carries the release prebuilt), writes the Wrangler configurations it
generates to .bricole-operator/ beside the file and dry-runs each, then prints the plan, every
effective limit with the ones the file sets marked, and the steps only you can take. It reads and writes nothing in the Cloudflare account.

Options:
  --config <file>        The operator file (default: ./bricole.jsonc)
  --diff <wrangler file> Also print how a current Wrangler file differs from the generated one

Example:
  ${p} check`;
    case "plan":
      return `Usage: ${p} plan [--config <file>] [--new] [--accept-change] [--promote] [--json] [--verbose]

Read the signed-in account and show what deploy would do.

Options:
  --config <file>     The operator file (default: ./bricole.jsonc)
  --promote           Check a one-way conversion using tenancy.promotion
  --new               Plan a first installation
  --accept-change     Plan the binding and identity changes deploy would accept
  --json              Print one JSON object
  --verbose           Include the refusal conditions

Example:
  ${p} plan --new`;
    case "deploy":
      return `Usage: ${p} deploy [--config <file>] [--new [--save]] [--accept-change] [--promote]

Does everything check does, reads the account, and refuses before any write if the host is
not what the file and flags say. Then it upgrades the host, or with --new installs it and
prints the operator token once. A single host also gets a one-time setup code.

Options:
  --config <file>     The operator file (default: ./bricole.jsonc)
  --promote           Convert an existing single host once, preserving its original workspace
  --new               Install a host that does not exist yet
  --save              With --new, save each new KV and D1 ID in the operator file
  --accept-change     Allow a changed KV namespace or single-host identity settings,
                      and adopt an identity Worker after an interrupted installation.
                      Managed Google identity bindings cannot be changed this way.

A Nothing to do verdict skips deployment and health checks.

Examples:
  ${p} deploy --new --save
  ${p} deploy`;
    case "login":
      return `Usage: ${p} login

Signs in to Cloudflare with the Wrangler this program pins, the same as wrangler login.

Example:
  ${p} login`;
    case "wrangler":
      return `Usage: ${p} wrangler [--config <file>] -- <wrangler arguments>

Runs the pinned Wrangler with the operator file's account. Everything after -- goes to
Wrangler untouched. It refuses a Wrangler configuration or a CLOUDFLARE_ACCOUNT_ID that
names another account, and --temporary.

Options:
  --config <file>     The operator file whose account Wrangler uses (default: ./bricole.jsonc)

Examples:
  ${p} wrangler -- whoami
  ${p} wrangler -- secret list --name bricole`;
    case "admin":
      return admin(adminProgram);
    case "help":
      return `Usage: ${p} help [<command>]

Shows the short help, or one command's help.

Example:
  ${p} help deploy`;
  }
}
