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
  }),
  z.strictObject({ stage: z.literal("redeem"), tenant, proof: googleClaims }),
]);
type Flow = z.infer<typeof flow>;
type Stage = Flow["stage"];
export type BrokerAction = { put: Flow; digest: string } | { take: Stage; digest: string };
export type BrokerResult = Flow | undefined;
const record = z.strictObject({ expires: z.number().int(), flow });

export const flowSeconds = 600;
const seconds = { start: 90, google: flowSeconds, redeem: 60 };
const cap = 2048;

/**
 * Single-use records in the registry's synchronous KV. Keep a separate cap per stage so
 * abandoned starts can't crowd out completions. The expiry index orders cleanup without
 * scanning the live records; even before cleanup every read checks its own deadline.
 */
export function brokerFlow(storage: DurableObjectStorage, action: BrokerAction): BrokerResult {
  const now = Date.now();
  const stage = "put" in action ? action.put.stage : action.take;
  const { kv } = storage;
  const prefix = "broker:" + stage + ":";
  const key = prefix + digest.parse(action.digest);
  const expiry = prefix + "expires:";
  const stamp = (time: number) => expiry + String(time).padStart(16, "0") + ":";
  const count = prefix + "count";
  return storage.transactionSync(() => {
    const size = kv.get<number>(count) ?? 0;
    if ("take" in action) {
      const saved = record.safeParse(kv.get(key));
      if (!saved.success) return undefined;
      const { expires, flow: value } = saved.data;
      kv.delete(key);
      kv.delete(stamp(expires) + key);
      kv.put(count, size - 1);
      return expires > now && value.stage === stage ? value : undefined;
    }
    const value = flow.parse(action.put);
    const expires = Math.min(now + seconds[stage] * 1000, value.tenant?.deadline ?? Infinity);
    if (expires <= now || kv.get(key) !== undefined) return undefined;
    const stale = [...kv.list<string>({ start: expiry, end: stamp(now + 1), limit: 16 })];
    for (const [index, expired] of stale) {
      kv.delete(expired);
      kv.delete(index);
    }
    if (size - stale.length >= cap) return undefined;
    kv.put(key, { expires, flow: value });
    kv.put(stamp(expires) + key, key);
    kv.put(count, size - stale.length + 1);
    return value;
  });
}
