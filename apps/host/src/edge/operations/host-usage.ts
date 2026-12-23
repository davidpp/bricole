import { day as dayMs } from "@bricole/protocol/constants";
import { ArtifactId, type HostUsage, type UsageProduct } from "@bricole/protocol";
import {
  DatasetFailure,
  hostRows,
  readHostUse,
  type Fetcher,
  type HostScope,
  type KnownObject,
} from "@bricole/cloudflare-usage";
import { costCard } from "@bricole/cloudflare-usage/cost-card";
import { artifactObjectId } from "../dispatch";
import { directory } from "../identity/store";
import type { Handler } from "./handler";
import { actingRefusal, hostGate } from "./host-gate";

// The host's use, read from Cloudflare's analytics at the time of the call and priced.
// Nothing is stored: every call reads Cloudflare again. The operator sets the token and the IDs
// and the IDs it reads (packages/operator providers.ts and generate.ts); without all of them the
// host is not configured.

declare global {
  interface Env {
    /** A read-only Account Analytics token, from the operator's shell; never logged or shown. */
    readonly CLOUDFLARE_ANALYTICS_TOKEN?: string;
    /** The operator file's `account`, `worker`, OAuth KV namespace and two DO namespaces. */
    readonly CLOUDFLARE_ANALYTICS_ACCOUNT?: string;
    readonly CLOUDFLARE_ANALYTICS_WORKER?: string;
    readonly CLOUDFLARE_ANALYTICS_KV?: string;
    readonly CLOUDFLARE_ANALYTICS_ARTIFACTS?: string;
    readonly CLOUDFLARE_ANALYTICS_DIRECTORY?: string;
  }
}

const maxDays = 31;
/** Each GraphQL request's limit: a Cloudflare that does not answer is an outage, not a wait. */
const timeoutMs = 15_000;

/** The token and what it reads, or undefined when any of them is unset. */
function configured(env: Env): { readonly token: string; readonly scope: HostScope } | undefined {
  const token = env.CLOUDFLARE_ANALYTICS_TOKEN ?? "";
  const scope: HostScope = {
    account: env.CLOUDFLARE_ANALYTICS_ACCOUNT ?? "",
    script: env.CLOUDFLARE_ANALYTICS_WORKER ?? "",
    kv: env.CLOUDFLARE_ANALYTICS_KV ?? "",
    artifacts: env.CLOUDFLARE_ANALYTICS_ARTIFACTS ?? "",
    directory: env.CLOUDFLARE_ANALYTICS_DIRECTORY ?? "",
  };
  if (token === "" || Object.values(scope).includes("")) return undefined;
  return { token, scope };
}

/** The UTC day `value` names, as epoch milliseconds at its start. */
const dayStart = (value: string) => Date.parse(`${value}T00:00:00Z`);
const dayOf = (at: number) => new Date(at).toISOString().slice(0, 10);

/** The span the query asks for: the last 7 closed days by default, at most 31, before today. */
export function usageSpan(
  query: { readonly from?: string | undefined; readonly to?: string | undefined },
  now: number,
): { readonly start: number; readonly end: number } | string {
  const today = now - (now % dayMs);
  const to = query.to === undefined ? today - dayMs : dayStart(query.to);
  const from = query.from === undefined ? to - 6 * dayMs : dayStart(query.from);
  if (to >= today) return "to must be a closed UTC day, before today.";
  if (from > to) return "from comes after to.";
  if ((to - from) / dayMs + 1 > maxDays) return `A read covers at most ${maxDays} days.`;
  return { start: from, end: to + dayMs };
}

const timedFetch: Fetcher = (url, init) =>
  fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });

const products: Readonly<Record<string, UsageProduct>> = {
  workers: "workers",
  do: "durable-objects",
  kv: "kv",
};

function productOf(price: string): UsageProduct {
  const product = products[price.split(".")[0] ?? ""];
  if (product === undefined) throw new Error(`No product for the price ${price}.`);
  return product;
}

export const readCloudflareUsage: Handler<"readCloudflareUsage"> = async ({ env, auth, input }) => {
  const gate = hostGate("host.maintain", auth);
  if (!gate.ok) return gate;
  if (env.MANAGED_DOMAIN !== undefined)
    return {
      ok: false,
      error: {
        error: "forbidden",
        message: "Cloudflare usage is unavailable on managed workspaces.",
      },
    };
  const reading = configured(env);
  if (reading === undefined)
    return { ok: true, status: 200, json: { configured: false } satisfies HostUsage };
  const span = usageSpan(input.query, Date.now());
  if (typeof span === "string")
    return { ok: false, error: { error: "invalid-request", message: span } };

  // Every artifact the directory has known, page by page, so a deleted one's use still has a name.
  const known: KnownObject[] = [];
  const page = 1000;
  let after: ArtifactId | undefined;
  for (;;) {
    const listed = await directory(env).listKnownArtifacts(gate.value, after, page);
    if (!listed.ok) return actingRefusal(listed.error);
    for (const { id, title, deleted } of listed.value)
      known.push({ artifact: id, objectId: artifactObjectId(env, id), title, deleted });
    if (listed.value.length < page) break;
    after = listed.value.at(-1)?.id;
  }

  let use: Awaited<ReturnType<typeof readHostUse>>;
  try {
    use = await readHostUse(reading.scope, span, costCard, reading.token, timedFetch);
  } catch (error) {
    // Only the dataset's fixed name: Cloudflare's words stay out of the log, scrubbed or not.
    const dataset = error instanceof DatasetFailure ? error.dataset : "unknown";
    console.error("readCloudflareUsage: Cloudflare read failed", { dataset });
    return {
      ok: false,
      error: {
        error: "unavailable",
        message: "Cloudflare's analytics did not answer. Try again in a moment.",
      },
    };
  }
  const rows = hostRows(known, use.artifactObjects, costCard);
  const prices = use.prices.map((row) => {
    // readHostUse answers every price or throws, so an unread quantity here is a bug.
    if (row.quantity === undefined || row.usd === undefined)
      throw new Error(`${row.price} was not read.`);
    return {
      price: row.price,
      product: productOf(row.price),
      unit: row.unit,
      quantity: row.quantity,
      usd: row.usd,
    };
  });
  const json: HostUsage = {
    configured: true,
    from: dayOf(span.start),
    to: dayOf(span.end - dayMs),
    usd: prices.reduce((sum, row) => sum + row.usd, 0),
    requestsByDay: [...use.requestsByDay]
      .toSorted(([a], [b]) => (a < b ? -1 : 1))
      .map(([day, requests]) => ({ day, requests })),
    prices,
    artifacts: rows.artifacts.map((row) => ({
      artifact: ArtifactId.parse(row.id),
      title: row.title,
      deleted: row.deleted,
      use: row.use,
      usd: row.usd,
    })),
    unmapped: rows.unmapped,
    host: use.directory,
  };
  return { ok: true, status: 200, json };
};
