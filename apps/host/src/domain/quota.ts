import { z } from "zod";

// Replacing a policy must be explicit about every allowance. Null means unlimited, not zero.
const allowance = z.int().nonnegative().nullable();
export const monthlyQuota = z.strictObject({
  creates: allowance,
  publishes: allowance,
  uploadBytes: allowance,
  // Added after the first three, so a policy written before it existed still reads, as uncapped.
  appRuns: allowance.default(null),
});
export type MonthlyQuota = z.infer<typeof monthlyQuota>;

// A deployment-wide burst limit for each workspace. Leaving it out, never null, means unlimited.
export const appRunsPerMinute = z.int().nonnegative();
