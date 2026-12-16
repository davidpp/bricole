#!/usr/bin/env bun
// bricole: parses the command line, runs the command and reports what it did or why it stopped.
// Publish and rollback are in ./publish, any host operation by its tool name in ./call, signing in
// in ./login, and the host and credential it reads in ./environment. The command is parsed and its
// inputs checked before anything is read or sent, and a project's .env that would change how a
// request is sent stops any command that sends one. No command asks a question; login waits for the
// person's answer in the browser, or for the address it ended on, pasted or piped to --finish.
import manifest from "../package.json" with { type: "json" };
import { parseCommandLine, type CommandName } from "./args";
import type { Operation } from "@bricole/protocol";
import { helpLine, refusalFix, runCall } from "./call";
import { Refused, type LoggedRequest } from "./client";
import { credentialFix, refuseRequestSettingsInEnvFile, tokenExported } from "./environment";
import { CliError, commandLine, callFailure, hiddenValue, program } from "./errors";
import { linkedArtifact } from "./link";
import { finishLogin, login } from "./login";
import { publish, rollback, type Invocation } from "./publish";

/** What to try after a host's refusal, by its code. */
function fixFor(code: string): string | null {
  if (called !== undefined) return refusalFix(called, code, reached());
  switch (code) {
    case "unauthenticated":
      return minted ? `${program} publish --help` : credentialFix();
    case "not-found":
      return `${program} call list_artifacts --relation owned`;
    case "forbidden":
      // A role only someone else grants: the host's sentence says whose, and nothing here fixes it.
      return null;
    default:
      return commandHelpLine();
  }
}

/** The help of the command that ran, for a failure nothing more specific fixes. */
const commandHelpLine = () =>
  called !== undefined
    ? helpLine(called)
    : command === undefined
      ? `${program} --help`
      : `${program} ${command} --help`;

/**
 * The keys bricole sets in a failure's JSON, and a lost answer's request key: a host's recovery
 * fields never take their place, so `try` is always the CLI's own choice, as on stderr.
 */
const reserved = new Set(["code", "message", "try", "status", "requestKey"]);

/** A failure's fields without any key bricole reserves. */
const hostFields = (fields: Readonly<Record<string, unknown>> = {}) =>
  Object.fromEntries(Object.entries(fields).filter(([key]) => !reserved.has(key)));

/** Any failure as the one shape bricole reports. */
function asCliError(error: unknown): CliError {
  if (error instanceof CliError) return error;
  if (error instanceof Refused) {
    const { error: code, message: said, ...fields } = error.body;
    // The host's sentence speaks of headers; the reader set an environment variable.
    const message =
      code !== "unauthenticated" || minted
        ? said
        : tokenExported()
          ? "The host did not accept BRICOLE_TOKEN. Check that it is an agent token, pat_…, that the host's admin issued and has not revoked."
          : "The host did not accept the sign-in, even after renewing it.";
    return new CliError(
      message,
      { code, try: fixFor(code), exit: 1, fields: { status: error.status, ...hostFields(fields) } },
      message === said,
    );
  }
  // The host answered, but not in the shape this CLI knows: never print the validator's issues.
  if (error instanceof Error && error.name === "ZodError")
    return new CliError(
      "The host's answer is not one this version of bricole understands. Check that BRICOLE_URL is your Bricole host.",
      { code: "unexpected-answer", try: `${program} --version`, exit: 1 },
    );
  return new CliError(
    error instanceof Error ? error.message : String(error),
    { code: "failed", try: commandHelpLine(), exit: 1 },
    true,
  );
}

const log: LoggedRequest[] = [];
/** The last artifact a request reached, read from the log's paths, so it is never a typed value. */
const reached = () =>
  log
    .map((request) => /^\/api\/artifacts\/(art_[a-z2-7]{26})/.exec(request.path)?.[1])
    .findLast((id) => id !== undefined);
const argv = process.argv.slice(2);
/** The reader's command, for a Try line that only repeats it. */
const again = commandLine(argv);
const options = argv.includes("--") ? argv.slice(0, argv.indexOf("--")) : argv;
const json = options.includes("--json");
const invocation: Invocation = { log, again, asCliError };
let command: CommandName | undefined;
/** The operation `call` runs. */
let called: Operation | undefined;
/** The flag values typed for it, which a host's refusal may quote back. */
let typed: readonly string[] = [];
let minted = false;
try {
  const parsed = parseCommandLine(argv, linkedArtifact);
  if (parsed.kind === "help")
    console.log(json ? JSON.stringify(parsed.document ?? { help: parsed.text }) : parsed.text);
  else if (parsed.kind === "version")
    console.log(
      json
        ? JSON.stringify({ name: "bricole", version: manifest.version })
        : `bricole ${manifest.version}`,
    );
  else if (parsed.kind === "call") {
    called = parsed.call.operation;
    typed = [...parsed.call.flags.values()].flat();
    await refuseRequestSettingsInEnvFile(".", process.env["NODE_ENV"]);
    console.log(await runCall(parsed.call, invocation));
  } else {
    command = parsed.command;
    const { values, positional } = parsed;
    minted = values["credential-stdin"] === true;
    await refuseRequestSettingsInEnvFile(".", process.env["NODE_ENV"]);
    console.log(
      command === "publish"
        ? await publish(values, positional, json, invocation)
        : command === "rollback"
          ? await rollback(values, positional, json, invocation)
          : values["finish"] === true
            ? await finishLogin(json)
            : await login(json, again),
    );
  }
} catch (error) {
  const failed = asCliError(error);
  // A host's sentence and fields may quote a credential or anything the reader typed, whichever
  // command sent the request: they are masked for every command, and the CLI's own are kept.
  const { message, failure: raw } = callFailure(failed, typed);
  // A Try line that would repeat a hidden value is left out rather than printed with a stand-in.
  const failure = raw.try?.includes(hiddenValue) === true ? { ...raw, try: null } : raw;
  const publishing = command === "publish" || command === "rollback";
  if (json) {
    // The artifact the failure names, else the last one a request reached.
    const artifact = failure.artifact ?? reached();
    console.log(
      JSON.stringify({
        ...(artifact === undefined ? {} : { artifact }),
        error: {
          code: failure.code,
          message,
          try: failure.try,
          ...Object.fromEntries(
            Object.entries(failure.fields ?? {}).filter(
              ([key]) => !["code", "message", "try"].includes(key),
            ),
          ),
        },
        ...(publishing ? { requests: log } : {}),
      }),
    );
  } else console.error(failure.try === null ? message : `${message}\nTry: ${failure.try}`);
  process.exit(failure.exit);
}
