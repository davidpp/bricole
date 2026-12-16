import { second } from "@bricole/protocol/constants";
/** Delay between retries of due work. A new create, grant or publish wakes the alarm at once. */
export const retryMs = 30 * second;

/**
 * When a starting object with pending work should run its alarm: now, unless one is already due.
 * An alarm set for later, such as the hour close an object set before metering was removed,
 * must not hold recovery back until it fires.
 */
export function startupAlarm(set: number | null, now: number): number | undefined {
  return set === null || set > now ? now : undefined;
}
