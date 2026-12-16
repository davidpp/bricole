import { AsyncLocalStorage } from "node:async_hooks";
import type { CapturedLog, LogCapture, LogLevel } from "./contract";

// Log capture: every console call app code makes, and its uncaught failures, are kept
// for the supervisor, which stores them outside the app's database. console is the isolate's own,
// and facets of many artifacts can share one isolate when they share a loader ID, so a
// call carries its own place through AsyncLocalStorage: an entry goes to the facet whose call made
// it, named with that call's tool, and never into another artifact's logs. An entry made outside
// every call, as while the app's modules load, is printed but kept for no artifact: the
// isolate may serve several, and none can be named as its owner.

/** What console prints is cut here, whatever the store keeps, so `wrangler dev` shows as before. */
const printedChars = 4096;

/**
 * Where a running call's entries go: its facet's pending entries, under the call's tool, held to
 * what the supervisor's retention keeps, which the call carries.
 */
type Call = {
  readonly tool: string | undefined;
  readonly into: CapturedLog[];
  readonly capture: LogCapture;
};

/**
 * Characters kept of a message at capture: one past the store's byte cut, since each character is at
 * least one byte, so a longer message still reaches the store longer than it keeps, and is marked cut.
 */
const keptChars = (capture: LogCapture) => capture.messageBytes + 1;

const calls = new AsyncLocalStorage<Call>();

const tokenShape = /pat_[A-Za-z0-9_-]{8,}/g;

/**
 * Anything shaped like a `pat_` token removed. No credential reaches app code, so this is a
 * second line; it runs here, before an entry is kept or printed, and again where it is stored.
 */
export function redact(message: string): string {
  return message.replace(tokenShape, "pat_[redacted]");
}

function text(value: unknown): string {
  if (typeof value === "string") return value;
  if (value instanceof Error) return value.stack ?? `${value.name}: ${value.message}`;
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

/**
 * Outside a request the Workers clock reads the epoch: an entry stamped so takes the time of the
 * drain, rather than one retention would drop.
 */
const unstamped = new Date(0).toISOString();

function stamp(): string {
  const now = Date.now();
  return now === 0 ? unstamped : new Date(now).toISOString();
}

function keep({ into, capture }: Call, entry: CapturedLog): void {
  into.push(entry);
  if (into.length > capture.entries) into.splice(0, into.length - capture.entries);
}

/**
 * Records one entry for the call it was made in, naming that call's tool, and returns the text to
 * print.
 */
export function record(level: LogLevel, values: readonly unknown[]): string {
  const whole = redact(values.map(text).join(" "));
  const call = calls.getStore();
  if (call !== undefined) {
    const message = whole.slice(0, keptChars(call.capture));
    const entry: CapturedLog = { at: stamp(), level, message };
    keep(call, call.tool === undefined ? entry : { ...entry, tool: call.tool });
  }
  return whole.slice(0, printedChars);
}

/** Routes console's levels through `record`, still printing each, redacted, for `wrangler dev`. */
export function captureConsole(): void {
  const levels: readonly LogLevel[] = ["debug", "info", "log", "warn", "error"];
  for (const level of levels) {
    const original = console[level].bind(console);
    console[level] = (...values: unknown[]) => {
      original(record(level, values));
    };
  }
  addEventListener("unhandledrejection", (event: PromiseRejectionEvent) => {
    record("error", ["Unhandled rejection:", event.reason]);
  });
}

/**
 * Runs `work` as one call serving `tool`, its entries kept in `into`: the facet's own list, so an
 * entry made after the call answers, from work it left in waitUntil, goes out with the next drain.
 */
export function within<T>(
  tool: string | undefined,
  into: CapturedLog[],
  capture: LogCapture,
  work: () => T,
): T {
  return calls.run({ tool, into, capture }, work);
}

/** A facet's entries since its last drain, oldest first. */
export function drain(into: CapturedLog[]): CapturedLog[] {
  const now = new Date().toISOString();
  return into.splice(0).map((entry) => (entry.at === unstamped ? { ...entry, at: now } : entry));
}
