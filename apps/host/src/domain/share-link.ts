import { second } from "@bricole/protocol/constants";
import type { Action, AnonymousViewer } from "@bricole/protocol";
import { ceilings, fixed, formatDuration, type Limits } from "@bricole/protocol/limits";

// The share link's rules as plain data: who it lets in, how far ahead it may expire,
// how long a visit lasts, how wrong passwords are throttled, and the viewer a visitor is to app
// code. The artifact object and the edge apply them, with the installation's limits; nothing here
// reads storage, a clock or the limits' var.

/** The password throttle's window, fixed.passwordWindowSeconds: a row is forgotten an hour on. */
export const passwordWindowMs = fixed.passwordWindowSeconds.value * second;

/**
 * Who can open an artifact besides the people with a grant: only they, anyone with its share link,
 * or anyone with the link and its password. The Share card's three choices name the same.
 */
export type ShareLinkMode = "private" | "link" | "password";

/**
 * The viewer a share-link visit is to app code: the least role, the actions the link holds,
 * and no id or label. The app's context and its forwarded request both carry this one.
 */
export function anonymousViewer(actions: Iterable<Action>): AnonymousViewer {
  return { kind: "anonymous", role: "viewer", actions: [...actions] };
}

/**
 * How far ahead a link may expire, lifetimes.maxLinkSeconds: the operation's ceiling, from which the
 * Share card's range of days is derived.
 */
export const maxLinkMs = (lifetimes: Limits["lifetimes"]) => lifetimes.maxLinkSeconds * second;

/** How far ahead an expiry a person chose is accepted, said as a refusal says it. */
export const maxLinkAhead = (lifetimes: Limits["lifetimes"]) =>
  formatDuration(lifetimes.maxLinkSeconds);

/** The password's PBKDF2-HMAC-SHA256 iterations: the production Workers cap. */
export const passwordIterations = ceilings.pbkdf2Iterations.value;

/**
 * When a visit started at `now` ends: lifetimes.visitSeconds after, or protectedVisitSeconds behind
 * a password, and never past the link.
 */
export function visitExpiry(
  now: number,
  password: boolean,
  linkExpiresAt: number | null,
  lifetimes: Limits["lifetimes"],
): number {
  const lifetime =
    now + (password ? lifetimes.protectedVisitSeconds : lifetimes.visitSeconds) * second;
  return linkExpiresAt === null ? lifetime : Math.min(lifetime, linkExpiresAt);
}

/**
 * A row of the password throttle: one per client address that failed, and one for the
 * artifact's hour, whose `lastAt` is when that hour began. Times are epoch milliseconds.
 */
export type ThrottleRow = {
  readonly failures: number;
  /** When the client may try again; undefined while its failures are still free. */
  readonly retryAt?: number;
  readonly lastAt: number;
};

/** The throttle's limits: throttles.passwordFreeFailures and the rest of the password keys. */
export type PasswordThrottle = Pick<
  Limits["throttles"],
  | "passwordFreeFailures"
  | "passwordFirstWaitSeconds"
  | "passwordLongestWaitSeconds"
  | "passwordFailuresPerHour"
>;

/** A client's row an hour past its last failure, or the artifact's an hour past its start, is gone. */
function live(row: ThrottleRow | undefined, now: number): ThrottleRow | undefined {
  return row !== undefined && now - row.lastAt < passwordWindowMs ? row : undefined;
}

/**
 * Whether a password attempt may be checked now, decided before any derivation: undefined if so,
 * else when it may be tried again. The client's own wait comes first, then the artifact's ceiling.
 */
export function throttled(
  client: ThrottleRow | undefined,
  artifact: ThrottleRow | undefined,
  now: number,
  limits: PasswordThrottle,
): number | undefined {
  const own = live(client, now);
  if (own?.retryAt !== undefined && own.retryAt > now) return own.retryAt;
  const hour = live(artifact, now);
  if (hour !== undefined && hour.failures >= limits.passwordFailuresPerHour)
    return hour.lastAt + passwordWindowMs;
  return undefined;
}

/**
 * The rows after one more failure at `now`. A client's first passwordFreeFailures cost nothing; each
 * one after sets a wait doubling from passwordFirstWaitSeconds to at most passwordLongestWaitSeconds.
 * The artifact's count starts a new hour when the last one has ended.
 */
export function afterFailure(
  client: ThrottleRow | undefined,
  artifact: ThrottleRow | undefined,
  now: number,
  limits: PasswordThrottle,
): { readonly client: ThrottleRow; readonly artifact: ThrottleRow } {
  const failures = (live(client, now)?.failures ?? 0) + 1;
  const over = failures - limits.passwordFreeFailures;
  const firstWaitMs = limits.passwordFirstWaitSeconds * second;
  const longestWaitMs = limits.passwordLongestWaitSeconds * second;
  const hour = live(artifact, now);
  return {
    client: {
      failures,
      lastAt: now,
      ...(over > 0
        ? { retryAt: now + Math.min(firstWaitMs * 2 ** (over - 1), longestWaitMs) }
        : {}),
    },
    artifact: { failures: (hour?.failures ?? 0) + 1, lastAt: hour?.lastAt ?? now },
  };
}

/** Whether a throttle row may be swept: past its hour, so `throttled` would ignore it anyway. */
export function throttleRowEnded(row: ThrottleRow, now: number): boolean {
  return live(row, now) === undefined;
}

/**
 * The part of a client address the throttle counts by: an IPv6 address cut to its /64, so one
 * household or host is one client, and an IPv4 address whole. Without an address, as on celld or
 * in local development, every client shares one key, the strictest case.
 */
export function clientKey(address: string | undefined): string {
  if (address === undefined || address === "") return "-";
  if (!address.includes(":")) return address;
  const [head = "", tail] = address.toLowerCase().split("::");
  const left = head === "" ? [] : head.split(":");
  const right = tail === undefined || tail === "" ? [] : tail.split(":");
  const groups =
    tail === undefined
      ? left
      : [...left, ...Array(8 - left.length - right.length).fill("0"), ...right];
  return `${groups
    .slice(0, 4)
    .map((group) => group.replace(/^0+(?=.)/, ""))
    .join(":")}::/64`;
}
