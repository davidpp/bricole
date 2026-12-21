import type { ErrorBody } from "@bricole/protocol";
import { z } from "zod";
import { monthlyQuota, type MonthlyQuota } from "../../domain/quota";

declare global {
  interface Env {
    readonly MANAGED_MONTHLY_QUOTA?: string;
  }
}

const unlimited: MonthlyQuota = {
  creates: null,
  publishes: null,
  uploadBytes: null,
  appRuns: null,
};
export function deploymentQuota(raw: string | undefined): MonthlyQuota {
  return raw === undefined ? unlimited : monthlyQuota.parse(JSON.parse(raw));
}

const count = z.int().nonnegative();
// A ledger saved before app runs were counted has no such counter and starts it at zero.
const counters = z.strictObject({
  creates: count,
  publishes: count,
  uploadBytes: count,
  appRuns: count.default(0),
});
const ledger = z.strictObject({ month: z.string().regex(/^\d{4}-\d{2}$/), used: counters });
const policyKey = "quota:override";
const usageKey = "quota:usage";

/** A run is one dispatch of a request or tool call to an app's server code; it carries no bytes. */
export type WriteAdmission = { kind: "create" | "publish" | "upload" | "run"; bytes: number };

function current(kv: DurableObjectStorage["kv"], defaults: MonthlyQuota, now: Date) {
  const month = now.toISOString().slice(0, 7);
  const saved = ledger.optional().parse(kv.get(usageKey));
  const used =
    saved?.month === month ? saved.used : { creates: 0, publishes: 0, uploadBytes: 0, appRuns: 0 };
  const override = monthlyQuota.optional().parse(kv.get(policyKey));
  return {
    month,
    resetsAt: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString(),
    limits: override ?? defaults,
    source: override === undefined ? "deployment" : "workspace",
    used,
  };
}

// Only the control origin can change this directory's policy. A change never clears usage.
export type QuotaChange = z.input<typeof monthlyQuota>;

export function workspaceQuota(
  storage: DurableObjectStorage,
  defaults: MonthlyQuota,
  change?: QuotaChange | null,
  now = new Date(),
) {
  return storage.transactionSync(() => {
    const { kv } = storage;
    if (change === null) kv.delete(policyKey);
    else if (change !== undefined) {
      // Older operator clients cannot name this field. Only explicit null removes a cap.
      const appRuns =
        change.appRuns === undefined ? current(kv, defaults, now).limits.appRuns : change.appRuns;
      kv.put(policyKey, monthlyQuota.parse({ ...change, appRuns }));
    }
    return current(kv, defaults, now);
  });
}

// Run inside the directory transaction that admits the write. Store only the current UTC
// month, even when uncapped, so lowering a limit cannot grant a second allowance.
export function charge(
  kv: DurableObjectStorage["kv"],
  defaults: MonthlyQuota,
  admission: WriteAdmission,
  now = new Date(),
): ErrorBody<"too-large"> | undefined {
  const { month, resetsAt, limits, used } = current(kv, defaults, now);
  const delta = {
    creates: admission.kind === "create" ? 1 : 0,
    publishes: admission.kind === "publish" ? 1 : 0,
    uploadBytes: count.parse(admission.bytes),
    appRuns: admission.kind === "run" ? 1 : 0,
  };
  for (const key of ["creates", "publishes", "uploadBytes", "appRuns"] as const) {
    if (delta[key] === 0) continue;
    const limit = limits[key];
    if (limit !== null && delta[key] > limit - used[key])
      return {
        error: "too-large",
        message: `This workspace's monthly ${key} limit is ${limit}. It resets at ${resetsAt}. Ask the operator to raise it.`,
      };
    used[key] += delta[key];
  }
  kv.put(usageKey, ledger.parse({ month, used }));
  return undefined;
}
