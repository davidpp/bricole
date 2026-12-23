import type { ObjectContext } from "../context";

/**
 * On a managed host, spends one of the workspace's app runs before app code is dispatched, and
 * answers the refusal's sentence when the month or the minute has none left. The run is spent
 * whether or not the runtime then runs the code, so a retry spends another.
 */
export async function runRefusal(context: ObjectContext): Promise<string | undefined> {
  if (context.env.MANAGED_HOST_ID === undefined) return undefined;
  const refused = await context.directory.admitRun();
  if (refused === undefined) return undefined;
  return refused === "minute"
    ? "This workspace has reached its per-minute app run limit."
    : "This workspace has reached its monthly app run limit.";
}
