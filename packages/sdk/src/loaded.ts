import { revisionMetric } from "@bricole/protocol/constants";

// Which revision this document is: the host stamps every answer from the head with
// the `bricole-revision` Server-Timing metric, removing any the app sent, and the browser lists it
// on the document's own navigation entry. /__bricole/context answers the head when it is read,
// which may already be a later revision than the one this page loaded.

/** The part of a PerformanceNavigationTiming this reads. */
type NavigationEntry = {
  readonly serverTiming?: readonly { readonly name: string; readonly description: string }[];
};

/**
 * The revision the host stamped on this document, or undefined without exactly one stamp to trust:
 * none, as in a browser that lists no server timing, or two, which the host never sends. Stamps
 * are counted in any case, as the host reserves the name, but only its own spelling is trusted.
 */
export function loadedRevision(entries: readonly NavigationEntry[]): number | undefined {
  const stamps =
    entries[0]?.serverTiming?.filter((entry) => entry.name.toLowerCase() === revisionMetric) ?? [];
  const [stamp] = stamps;
  if (stamps.length !== 1 || stamp!.name !== revisionMetric) return undefined;
  if (!/^[1-9]\d{0,15}$/.test(stamp!.description)) return undefined;
  const revision = Number(stamp!.description);
  return Number.isSafeInteger(revision) ? revision : undefined;
}
