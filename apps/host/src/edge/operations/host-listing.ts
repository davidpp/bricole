import { backfillListing as backfill } from "../catalog/backfill";
import type { Handler } from "./handler";
import { actingRefusal, hostGate } from "./host-gate";

/** Asks each named artifact to re-send its listing state: host maintenance. */
export const backfillListing: Handler<"backfillListing"> = async ({ env, auth, input }) => {
  const gate = hostGate("host.maintain", auth);
  if (!gate.ok) return gate;
  const report = await backfill(env, input.body.artifacts, gate.value);
  return report.ok ? { ok: true, status: 200, json: report.value } : actingRefusal(report.error);
};
