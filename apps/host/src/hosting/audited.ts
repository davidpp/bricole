import type { AuditIntent, AuditOutcome } from "./audit";
import type { HostRegistry } from "./registry-object";

type Ledger = Pick<DurableObjectStub<HostRegistry>, "beginAudit" | "finishAudit">;

/**
 * Runs one control change between a saved intent and its outcome. If the intent cannot be saved,
 * the change is never asked for. The change is a separate call, so no transaction spans them: a
 * call that throws may still have taken effect, and a lost outcome leaves the entry pending.
 */
export async function audited<T>(
  ledger: Ledger,
  intent: AuditIntent,
  change: () => Promise<T>,
  judge: (value: T) => AuditOutcome,
): Promise<T> {
  const entry = await ledger.beginAudit(intent);
  // The change is already decided here. Hiding its answer would invite a needless second attempt.
  const finish = async (outcome: AuditOutcome) => {
    try {
      await ledger.finishAudit(entry, outcome);
    } catch {
      console.error("audit: outcome not saved", { entry, action: intent.action });
    }
  };
  let value: T;
  try {
    value = await change();
  } catch (error) {
    await finish({ result: "failed" });
    throw error;
  }
  await finish(judge(value));
  return value;
}
