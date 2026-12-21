import { z } from "zod";

// Replacing a policy must be explicit about every allowance. Null means unlimited, not zero.
const allowance = z.int().nonnegative().nullable();
export const monthlyQuota = z.strictObject({
  creates: allowance,
  publishes: allowance,
  uploadBytes: allowance,
});
export type MonthlyQuota = z.infer<typeof monthlyQuota>;
