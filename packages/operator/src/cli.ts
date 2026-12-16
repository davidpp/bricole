#!/usr/bin/env bun
// bricole-operator: one Bricole host described by its bricole.jsonc, checked locally, installed
// and upgraded, under the command-line grammar every Bricole command shares.
import { isLoopback, operatorToken, runAdmin } from "./admin";
import { parseCommand, planJson, type Command } from "./args";
import { check, fromCheckout, passThrough } from "./check";
import { deploy } from "./deploy";
import { readOperatorFile } from "./file";
import { commandHelp, shortHelp } from "./help";
import { init } from "./init";
import {
  adminProgram,
  CliError,
  devAdminWrapper,
  displayValue,
  hiddenValue,
  pasted,
  program,
  usageError,
  version,
} from "./program";
import { whyMasked } from "./typed.generated";
import { assertPinned, runWrangler } from "./wrangler";

/**
 * The development host `bun run admin` targets (tools/admin.ts), which has no operator file. Only
 * that wrapper, started from a checkout, may set it; anywhere else it is refused rather than
 * obeyed, so the operator token goes to the host the operator file names and nowhere else.
 */
const devAdminUrl = "BRICOLE_OPERATOR_ADMIN_URL";

/** The admin command's host: the operator file's, or the development wrapper's. */
async function adminHost(command: Extract<Command, { kind: "admin" }>): Promise<URL> {
  const override = process.env[devAdminUrl];
  if (override === undefined || override === "") {
    const config = await readOperatorFile(command.config, `admin ${command.admin.command}`);
    return new URL(`https://${config.domains.host}`);
  }
  if (!devAdminWrapper || !fromCheckout())
    throw usageError(
      `${devAdminUrl} is set, but admin sends the operator token only to the host its operator file names.`,
      `unset ${devAdminUrl}`,
    );
  if (command.configNamed)
    throw usageError(
      "bun run admin targets BRICOLE_URL and reads no operator file, so it refuses --config.",
      ["bun run operator", ...process.argv.slice(2).map((word) => pasted(word))].join(" "),
    );
  // Decided from the address as typed: every later message may then name its host.
  if (displayValue(override) !== override)
    throw usageError(
      `BRICOLE_URL ${whyMasked(override)}, and admin sends the operator token only to a plain address; set it to the host's origin alone, as https://localhost:8787.`,
    );
  const host = URL.canParse(override) ? new URL(override) : undefined;
  // The token travels in the clear over http, so only to a host on this machine.
  if (
    host === undefined ||
    !(host.protocol === "https:" || (host.protocol === "http:" && isLoopback(host)))
  )
    throw usageError(
      `BRICOLE_URL ${displayValue(override)} is not an https address, and admin sends the operator token over http only to localhost.`,
      // Without a host to repeat, the sentence alone says what to fix.
      host === undefined || host.host === ""
        ? undefined
        : `BRICOLE_URL=https://${host.host} bun run admin ${process.argv
            .slice(3)
            .map((word) => pasted(word))
            .join(" ")}`.trimEnd(),
    );
  return host;
}

async function run(command: Command): Promise<number> {
  switch (command.kind) {
    case "help":
      (command.missing ? console.error : console.log)(
        command.command === undefined ? shortHelp(program) : commandHelp(command.command, program),
      );
      return command.missing ? 2 : 0;
    case "version":
      console.log(
        command.json
          ? JSON.stringify({ name: "bricole-operator", version: await version() }, null, 2)
          : `bricole-operator ${await version()}`,
      );
      return 0;
    case "init":
      return init(command.file, command.signIn);
    case "check":
      return check(command.config, command.diff);
    case "plan":
    case "deploy":
      return deploy(command.config, command);
    case "login":
      return (await runWrangler(["login"])).code;
    case "wrangler": {
      const config = await readOperatorFile(command.config, "wrangler");
      await assertPinned(command.args, process.cwd(), config.account, passThrough(command.config));
      return (await runWrangler(command.args, { account: config.account })).code;
    }
    case "admin": {
      const token = operatorToken();
      const answer = await runAdmin(command.admin, await adminHost(command), token);
      console.log(JSON.stringify(answer, null, 2));
      return 0;
    }
  }
}

function report(error: unknown, json: boolean): number {
  const known = error instanceof CliError;
  // Every expected failure is a CliError; anything else is shown as its message alone, never a stack.
  const message = (error instanceof Error ? error.message : String(error)).replaceAll(
    hiddenValue,
    "(hidden)",
  );
  // A Try line that would repeat a hidden value is left out rather than printed with a stand-in.
  const fix = known && error.try !== null && !error.try.includes(hiddenValue) ? error.try : null;
  if (json)
    console.log(
      JSON.stringify(
        { error: { code: known && error.exitCode === 2 ? "usage" : "failed", message, try: fix } },
        null,
        2,
      ),
    );
  else {
    console.error(message);
    if (fix !== null) console.error(`Try: ${fix}`);
  }
  return known ? error.exitCode : 1;
}

let code: number;
try {
  code = await run(parseCommand(process.argv.slice(2), process.cwd(), program, adminProgram));
} catch (error) {
  code = report(error, planJson(process.argv.slice(2)));
}
process.exit(code);
