// What bricole reads from the environment: the host, BRICOLE_URL, and the credential: the agent
// token, BRICOLE_TOKEN, which a project's .env file may not supply, else the stored sign-in.
// A project's .env may not set how requests are sent either: a proxy or the certificate check.
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { unreachable } from "./client";
import { CliError, program, shown, usageError } from "./errors";
import {
  entryOf,
  fixedCredential,
  readStore,
  renewAtHost,
  signInCredential,
  signInStorePath,
  type Credential,
} from "./sign-in";

/** BRICOLE_URL as an origin. There is no default: a silent one hid which host was meant. */
export function hostFromEnvironment(): URL {
  const raw = process.env["BRICOLE_URL"];
  const fix = "export BRICOLE_URL=https://your-host.example.com";
  if (raw === undefined || raw === "")
    throw new CliError("BRICOLE_URL is not set. It is your Bricole host's address.", {
      code: "missing-url",
      try: fix,
      exit: 2,
    });
  const url = URL.canParse(raw) ? new URL(raw) : undefined;
  // Never quoted back: an address can carry a user and password.
  if (url === undefined || (url.protocol !== "https:" && url.protocol !== "http:"))
    throw new CliError("BRICOLE_URL is not a web address that starts with https:// or http://.", {
      code: "missing-url",
      try: fix,
      exit: 2,
    });
  // A path, a query or a fragment would be dropped silently, and the reader meant one host.
  // A bare ? or # parses to an empty query or fragment, so the typed text is checked too.
  // Every later message names the host, so one shaped like a token is refused before any is printed.
  if (shown(url.origin) !== url.origin)
    throw usageError(
      "BRICOLE_URL looks like a token, not a host's address; the token goes in BRICOLE_TOKEN.",
      fix,
    );
  if (url.pathname !== "/" || url.search !== "" || url.hash !== "" || /[?#]/.test(raw))
    throw usageError(
      `BRICOLE_URL is a host's address, with no path, query or fragment: use ${url.origin}.`,
      `export BRICOLE_URL=${url.origin}`,
    );
  return new URL(url.origin);
}

export const tokenFix = "read -rs BRICOLE_TOKEN && export BRICOLE_TOKEN";

/** Plain HTTP would expose a sign-in or token on the way to a remote host. */
export function requireHttps(base: URL, kind: "sign-in" | "credential"): void {
  if (base.protocol === "https:" || ["localhost", "127.0.0.1", "[::1]"].includes(base.hostname))
    return;
  throw new CliError(
    kind === "sign-in"
      ? `bricole signs in only over https, and BRICOLE_URL is ${base.origin}; use the host's https:// address.`
      : `bricole requires HTTPS to send a credential to ${base.host}.`,
    { code: `${kind}-needs-https`, try: `export BRICOLE_URL=https://${base.host}`, exit: 2 },
  );
}

type Assignment = { readonly name: string; readonly value: string };

/**
 * The assignments in a .env file's text, one per line, as Bun reads them: an optional `export`,
 * the name, then `=`, or `:` followed by a space or tab; the value unquoted, or cut at a `#`.
 */
function assignments(text: string): Assignment[] {
  return [...text.matchAll(/^[ \t]*(?:export[ \t]+)?([\w.-]+)[ \t]*(?:=|:(?=[ \t]))(.*)$/gm)].map(
    ([, name = "", rest = ""]) => {
      const raw = rest.trim();
      const quoted = /^(["'`])(.*?)\1/.exec(raw);
      return { name, value: quoted ? (quoted[2] ?? "") : (raw.split("#")[0] ?? "").trim() };
    },
  );
}

/**
 * The first of `files` in `folder` with an assignment `matches`, and the names it assigns so, in
 * `names`' order. Bun loads .env files into the environment before bricole runs, so a value found
 * there may be a project file's and not one the author exported.
 */
async function envFileSetting(
  files: readonly string[],
  names: readonly string[],
  matches: (assignment: Assignment) => boolean,
  folder: string,
): Promise<{ readonly file: string; readonly names: readonly string[] } | undefined> {
  for (const file of files) {
    const text = await Bun.file(join(folder, file))
      .text()
      .catch(() => "");
    const set = new Set(
      assignments(text)
        .filter((assignment) => names.includes(assignment.name) && matches(assignment))
        .map(({ name }) => name),
    );
    if (set.size > 0) return { file, names: names.filter((name) => set.has(name)) };
  }
  return undefined;
}

/** Every file in `folder` named like a .env, whether or not Bun loads it in this run. */
async function envNamedFiles(folder: string): Promise<string[]> {
  const entries = await readdir(folder).catch(() => [] as string[]);
  return entries.filter((entry) => /^\.env(\.[\w-]+)*$/.test(entry)).toSorted();
}

/**
 * A .env-named file in this folder that gives BRICOLE_TOKEN a value stops the command, whatever
 * else is set, whether or not Bun loads that file: a token kept in a project file is the problem.
 * An empty one, as a .env.example's placeholder is, holds no token and is not refused.
 */
export async function refuseTokenInEnvFile(): Promise<void> {
  const file = (
    await envFileSetting(
      await envNamedFiles("."),
      ["BRICOLE_TOKEN"],
      ({ value }) => value !== "",
      ".",
    )
  )?.file;
  if (file !== undefined)
    throw new CliError(
      `${shown(file)} in this folder sets BRICOLE_TOKEN. bricole reads the token only from the environment you export, never from a project file. Remove that line from ${shown(file)}, then export the token in your shell.`,
      { code: "token-in-env-file", try: tokenFix, exit: 2 },
    );
}

/** The files Bun loads in a mode, which NODE_ENV names: production, test, else development. */
const filesOfMode = (mode: string) =>
  mode === "test"
    ? [".env", ".env.test", ".env.test.local"]
    : [".env", ".env.local", `.env.${mode}`, `.env.${mode}.local`];
const modeOf = (nodeEnv: string | undefined) =>
  nodeEnv === "production" || nodeEnv === "test" ? nodeEnv : "development";

/**
 * The .env files Bun loaded for this run. Bun chooses them by NODE_ENV as exported, and a file it
 * loads in development may set NODE_ENV too, which then reads here as if exported: when a
 * development file assigns the value seen, either mode's files may have been loaded, so both count.
 */
async function loadedEnvFiles(folder: string, nodeEnv: string | undefined): Promise<string[]> {
  const mode = modeOf(nodeEnv);
  const development = filesOfMode("development");
  if (mode === "development") return development;
  const fromFile = await envFileSetting(
    development,
    ["NODE_ENV"],
    ({ value }) => value === nodeEnv,
    folder,
  );
  return fromFile === undefined
    ? filesOfMode(mode)
    : [...new Set([...development, ...filesOfMode(mode)])];
}

/**
 * The variables Bun applies to every request it sends that a .env it loads can set: a proxy, a
 * host that skips the proxy, and the certificate check turned off.
 */
export const requestSettings = [
  "HTTP_PROXY",
  "http_proxy",
  "HTTPS_PROXY",
  "https_proxy",
  "ALL_PROXY",
  "all_proxy",
  "NO_PROXY",
  "no_proxy",
  "NODE_TLS_REJECT_UNAUTHORIZED",
] as const;

/** An assignment that changes a request: any proxy value but an empty one, and the check off. */
const changesRequests = ({ name, value }: Assignment) =>
  name === "NODE_TLS_REJECT_UNAUTHORIZED" ? value === "0" : value !== "";

/** "A", "A and B", "A, B and C". */
const listed = (names: readonly string[]) =>
  names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

/**
 * A .env Bun loaded in `folder` that sets a variable changing where or how a request is sent stops
 * every command that sends one, with or without a credential, before anything is sent: a
 * project's own proxy or turned-off certificate check would otherwise carry bricole's credentials
 * too. Exported, the same variable is the person's choice and is used, once no loaded file sets it.
 */
export async function refuseRequestSettingsInEnvFile(
  folder: string,
  nodeEnv: string | undefined,
): Promise<void> {
  const found = await envFileSetting(
    await loadedEnvFiles(folder, nodeEnv),
    requestSettings,
    changesRequests,
    folder,
  );
  if (found === undefined) return;
  const { file, names } = found;
  const [it, changes] = names.length === 1 ? ["it", "changes"] : ["them", "change"];
  throw new CliError(
    `${shown(file)} in this folder sets ${listed(names)}, which ${changes} where or how bricole sends its requests, and bricole stops while a project file sets ${it}: remove ${it} from ${shown(file)}, and export ${it} in your shell instead if bricole should use ${it}.`,
    { code: "request-setting-in-env-file", try: null, exit: 2 },
  );
}

/** True when BRICOLE_TOKEN is set, which comes before any sign-in. */
export const tokenExported = () => (process.env["BRICOLE_TOKEN"] ?? "") !== "";

/** What fixes a credential the host refused: the token's export, or signing in again. */
export const credentialFix = () => (tokenExported() ? tokenFix : `${program} login`);

/**
 * What every request to `base` is sent with, decided before anything is sent: an exported
 * BRICOLE_TOKEN, else the sign-in `bricole login` stored for this host. A secret is never a flag,
 * a minted credential goes on stdin, and a token in a project's .env stops the command.
 */
export async function credentialFromEnvironment(base: URL, again: string): Promise<Credential> {
  await refuseTokenInEnvFile();
  const token = process.env["BRICOLE_TOKEN"];
  if (token !== undefined && token !== "") {
    if (token.startsWith("ppc_"))
      throw new CliError(
        `BRICOLE_TOKEN holds a minted publish credential. A minted credential is read from stdin by ${program} publish --credential-stdin; BRICOLE_TOKEN is an agent token, pat_….`,
        { code: "minted-credential-in-token", try: `${program} publish --help`, exit: 2 },
      );
    requireHttps(base, "credential");
    return fixedCredential(token);
  }
  requireHttps(base, "sign-in");
  const path = signInStorePath();
  const origin = base.origin;
  const entry = entryOf(await readStore(path), origin, path);
  if (entry === undefined)
    throw new CliError(
      `bricole is not signed in to ${origin} and BRICOLE_TOKEN is not set: sign in once with ${program} login, which keeps running until the person allows it in a browser, so an agent starts it in the background and passes the address it prints on; or export an agent token from the host's admin.`,
      { code: "not-signed-in", try: `${program} login`, exit: 2 },
    );
  const renew = renewAtHost(origin, again, (error) => unreachable(base, [error], again));
  return signInCredential(path, origin, entry, renew, again);
}
