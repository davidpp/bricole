import { z } from "zod";
import { googleClaims } from "./google";

const digest = z.string().regex(/^[0-9a-f]{64}$/);
const tenant = z.strictObject({
  id: z.string().regex(/^[0-9a-f]{24}$/),
  host: z.string().min(1).max(253),
  cookie: digest,
  next: z.string().max(8192),
  deadline: z.number().int(),
});
export type Tenant = z.infer<typeof tenant>;

// Each leg needs a different secret: the hidden POST field, the broker cookie, then the
// originating host's cookie. Only their digests cross the registry boundary.
const flow = z.discriminatedUnion("stage", [
  z.strictObject({ stage: z.literal("start"), tenant }),
  z.strictObject({
    stage: z.literal("google"),
    state: z.string().min(1).max(512),
    stateCookie: z.string().min(1).max(4096),
    tenant: tenant.optional(),
    chooser: z.literal(true).optional(),
  }),
  z.strictObject({ stage: z.literal("identity"), proof: googleClaims }),
  z.strictObject({ stage: z.literal("redeem"), tenant, proof: googleClaims }),
]);
type Flow = z.infer<typeof flow>;
type Stage = Flow["stage"];
export type BrokerAction =
  | { put: Flow; digest: string }
  | { take: Stage; digest: string }
  | { read: "identity"; digest: string };
export type BrokerResult = Flow | undefined;
const record = z.strictObject({ expires: z.number().int(), flow });

export const flowSeconds = 600;
export const identitySeconds = 600;
const seconds = { identity: identitySeconds, start: 90, google: flowSeconds, redeem: 60 };

// Only provisioned workspaces and the chooser get a budget. A ten-minute flow spans
// at most eleven minute buckets, bounding each site's live handoffs without a
// shared cutoff that lets several busy sites prevent every other site signing in.
export function allowStart(
  storage: DurableObjectStorage,
  client: string,
  id?: string,
  organization = false,
): boolean {
  const { kv } = storage;
  const prefix = "broker:starts:";
  const bucket = prefix + String(Math.floor(Date.now() / 60000)).padStart(12, "0") + ":";
  const site = bucket + (id === undefined ? "chooser" : tenant.shape.id.parse(id));
  const address = bucket + (organization ? "org:" + site + ":" : "") + digest.parse(client);
  return storage.transactionSync(() => {
    const attempts = kv.get<number>(address) ?? 0;
    const starts = kv.get<number>(site) ?? 0;
    if (attempts >= 30 || (!organization && starts >= 80)) return false;
    for (const [key] of kv.list({ start: prefix, end: bucket, limit: 4 })) kv.delete(key);
    kv.put(address, attempts + 1);
    if (!organization) kv.put(site, starts + 1);
    return true;
  });
}

/**
 * Only the auth-origin identity permits repeated reads, without extending its lifetime.
 * The expiry index orders cleanup without scanning live records. Every read checks its deadline.
 */
export function brokerFlow(storage: DurableObjectStorage, action: BrokerAction): BrokerResult {
  const now = Date.now();
  const stage = "put" in action ? action.put.stage : "read" in action ? action.read : action.take;
  const { kv } = storage;
  const prefix = "broker:" + stage + ":";
  const key = prefix + digest.parse(action.digest);
  const expiry = prefix + "expires:";
  const stamp = (time: number) => expiry + String(time).padStart(16, "0") + ":";
  return storage.transactionSync(() => {
    if (!("put" in action)) {
      const saved = record.safeParse(kv.get(key));
      if (!saved.success) return undefined;
      const { expires, flow: value } = saved.data;
      if ("take" in action || expires <= now) {
        kv.delete(key);
        kv.delete(stamp(expires) + key);
      }
      return expires > now && value.stage === stage ? value : undefined;
    }
    const value = flow.parse(action.put);
    const expires = Math.min(
      now + seconds[stage] * 1000,
      value.stage === "identity" ? Infinity : (value.tenant?.deadline ?? Infinity),
    );
    if (expires <= now || kv.get(key) !== undefined) return undefined;
    const stale = [...kv.list<string>({ start: expiry, end: stamp(now + 1), limit: 16 })];
    for (const [index, expired] of stale) {
      kv.delete(expired);
      kv.delete(index);
    }
    kv.put(key, { expires, flow: value });
    kv.put(stamp(expires) + key, key);
    return value;
  });
}
