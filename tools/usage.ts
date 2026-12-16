// What a host costs on Cloudflare, from Cloudflare's own analytics. The host
// meters nothing itself; this reads the account's GraphQL totals and prices them with protocol's
// cost card, as the host's Usage page does. See `bun run usage help`.
import { ArtifactId, ArtifactObjectEntry } from "@bricole/protocol";
import {
  anyRead,
  costRows,
  readCloudflare,
  readObjects,
  scrub,
  useRows,
  type Fetcher,
  type KnownObject,
  type ObjectUse,
  type Scope,
} from "@bricole/cloudflare-usage";
import { costCard as card } from "@bricole/cloudflare-usage/cost-card";
import { renderCost, renderUse } from "./cloudflare-analytics";

const help = `bun run usage <command>

  cost --from <day> --to <day> --account <id> --script <name> --kv <id> [--namespaces <id,id>]
      Cloudflare's GraphQL totals for the host's Worker script, Durable Object namespaces and
      OAuth KV over whole UTC days (such as 2026-11-29, both inclusive, at most 31, before today),
      each priced at its overage rate. --account defaults to CLOUDFLARE_ACCOUNT_ID; without
      --namespaces every Durable Object namespace on the account is read. The read-only Account
      Analytics token comes from CLOUDFLARE_ANALYTICS_TOKEN, never an argument. cost is the whole
      command: the host keeps no usage of its own to set beside it.

  cost --by artifact --from <day> --to <day> --account <id> --artifacts <id> [--namespaces <id,id>]
      The same days, priced per artifact: Cloudflare's per-object requests, CPU, duration and rows
      in the Artifact namespace --artifacts, joined to the host's artifacts by the object ID each
      is stored under. Objects no artifact maps to are one row, and each namespace in
      --namespaces (the directory's) is one host-overhead row. The artifacts come from the host's
      listArtifactObjects at BRICOLE_URL, with an admin's pat_ token from BRICOLE_TOKEN, never an
      argument.`;

const dayMs = 86_400_000;
const maxDays = 31;

/** Bun's fetch with verbose logging off, so BUN_CONFIG_VERBOSE_FETCH cannot print the token. */
export const quietFetch: Fetcher = (url, init) => fetch(url, { ...init, verbose: false });

function flags(args: readonly string[]): Map<string, string> {
  const values = new Map<string, string>();
  for (let index = 0; index < args.length; index += 2) {
    const name = args[index];
    const value = args[index + 1];
    if (!name?.startsWith("--") || value === undefined || values.has(name)) throw new Error(help);
    values.set(name.slice(2), value);
  }
  return values;
}

/** The start of the UTC day `--name` gives, in epoch milliseconds. */
function day(values: Map<string, string>, name: string): number {
  const value = values.get(name) ?? "";
  const start = Date.parse(`${value}T00:00:00Z`);
  // A day that does not exist, such as 2026-02-29, parses as another: refuse it, never price it.
  if (Number.isNaN(start) || new Date(start).toISOString().slice(0, 10) !== value)
    throw new Error(`--${name} takes a UTC day that exists, such as 2026-11-29.\n\n${help}`);
  return start;
}

/** The Cloudflare scope to read, from its flags, checked before any request. */
function scopeOf(values: Map<string, string>): Scope {
  const account = values.get("account") ?? process.env["CLOUDFLARE_ACCOUNT_ID"];
  const script = values.get("script");
  const kv = values.get("kv");
  if (!account || !script || !kv)
    throw new Error(`cost needs --account, --script and --kv.\n\n${help}`);
  const namespaces = values.get("namespaces")?.split(",").filter(Boolean) ?? [];
  for (const id of [account, kv, ...namespaces]) if (!hexId.test(id)) throw new Error(idMessage);
  return { account, script, kv, namespaces };
}

const hexId = /^[0-9a-f]{32}$/;
const idMessage = "An account, KV or Durable Object namespace ID is 32 lowercase hex characters.";

/**
 * Every artifact the host has known, page by page, from listArtifactObjects. The token goes only
 * in the Authorization header, with verbose fetch logging off.
 */
export async function readKnownObjects(
  host: URL,
  token: string,
  fetcher: typeof fetch = fetch,
): Promise<KnownObject[]> {
  // An admin's token never crosses the network in clear: plain HTTP only to this machine.
  if (host.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(host.hostname))
    throw new Error("BRICOLE_URL must be https://, unless it is localhost.");
  const known: KnownObject[] = [];
  let cursor: string | null = null;
  do {
    const url = new URL("/api/host/artifact-objects", host);
    url.searchParams.set("limit", "1000");
    if (cursor !== null) url.searchParams.set("cursor", cursor);
    const response = await fetcher(url, {
      verbose: false,
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
    });
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const message = (body as { message?: unknown } | null)?.message;
      throw new Error(
        scrub(
          `The host answered ${response.status} to listArtifactObjects${typeof message === "string" ? `: ${message}` : "."}`,
          token,
        ),
      );
    }
    const page = body as { artifacts?: unknown; nextCursor?: unknown } | null;
    known.push(...ArtifactObjectEntry.array().parse(page?.artifacts));
    const next = ArtifactId.nullable().parse(page?.nextCursor);
    // IDs come in order, so a cursor that does not move forward would page forever.
    if (next !== null && cursor !== null && next <= cursor)
      throw new Error("The host answered a cursor that does not advance.");
    cursor = next;
  } while (cursor !== null);
  return known;
}

/** Each artifact's cost: the Artifact namespace's objects joined to the host's artifacts. */
async function byArtifact(values: Map<string, string>, span: { start: number; end: number }) {
  const account = values.get("account") ?? process.env["CLOUDFLARE_ACCOUNT_ID"];
  const artifacts = values.get("artifacts");
  if (!account || !artifacts)
    throw new Error(`cost --by artifact needs --account and --artifacts.\n\n${help}`);
  const overhead = values.get("namespaces")?.split(",").filter(Boolean) ?? [];
  for (const id of [account, artifacts, ...overhead])
    if (!hexId.test(id)) throw new Error(idMessage);
  // The Artifact namespace read twice would count every artifact's use twice.
  if (overhead.includes(artifacts))
    throw new Error(
      "--namespaces names the host-overhead namespaces: leave --artifacts out of it.",
    );
  const hostToken = process.env["BRICOLE_TOKEN"] ?? "";
  const hostUrl = process.env["BRICOLE_URL"] ?? "";
  if (!hostToken || !hostUrl)
    throw new Error("Set BRICOLE_URL to the host and BRICOLE_TOKEN to an admin's pat_ token.");
  const token = process.env["CLOUDFLARE_ANALYTICS_TOKEN"] ?? "";
  const known = await readKnownObjects(new URL(hostUrl), hostToken);
  const objects = await readObjects(account, artifacts, span, token, quietFetch);
  const overheadObjects = new Map<string, Map<string, ObjectUse>>();
  for (const namespace of overhead)
    overheadObjects.set(namespace, await readObjects(account, namespace, span, token, quietFetch));
  const rows = useRows(known, artifacts, objects, overheadObjects, card);
  return renderUse(rows, span, account, artifacts, known.length);
}

async function main(args: readonly string[]): Promise<string> {
  const [command, ...given] = args;
  if (command !== "cost") throw new Error(help);
  const values = flags(given);
  const perArtifact = values.has("by");
  if (perArtifact && values.get("by") !== "artifact") throw new Error(help);
  const allowed = perArtifact
    ? ["by", "from", "to", "account", "artifacts", "namespaces"]
    : ["from", "to", "account", "script", "kv", "namespaces"];
  for (const name of values.keys()) if (!allowed.includes(name)) throw new Error(help);
  // Checked first: without it nothing can be read, whatever the other flags say.
  const token = process.env["CLOUDFLARE_ANALYTICS_TOKEN"] ?? "";
  if (!token)
    throw new Error("Set CLOUDFLARE_ANALYTICS_TOKEN to a read-only Account Analytics token.");
  const from = day(values, "from");
  const to = day(values, "to");
  if (from > to) throw new Error("--from comes after --to.");
  if ((to - from) / dayMs + 1 > maxDays) throw new Error(`One run covers at most ${maxDays} days.`);
  const now = Date.now();
  if (to >= now - (now % dayMs)) throw new Error("--to must be a closed UTC day, before today.");
  const span = { start: from, end: to + dayMs };
  if (perArtifact) return byArtifact(values, span);
  const scope = scopeOf(values);
  const rows = costRows(await readCloudflare(scope, span, card, token, quietFetch), card);
  const output = renderCost(rows, span, scope);
  // With no dataset read there is no Cloudflare figure at all: the run fails, table shown.
  if (!anyRead(rows)) throw new Error(output);
  return output;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  // Asking for help succeeds on stdout; a wrong command or argument shows the same text and fails.
  if (args.length === 1 && ["help", "--help", "-h"].includes(args[0] ?? "")) {
    console.log(help);
    process.exit(0);
  }
  try {
    const output = await main(args);
    if (output) console.log(output);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
