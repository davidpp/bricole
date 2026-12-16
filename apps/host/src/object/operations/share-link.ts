import { ticketLifetimeMs } from "../../domain/entry-ticket";
import type { Result } from "@bricole/protocol";
import type { Limits } from "@bricole/protocol/limits";
import { decideArtifact } from "../../domain/gate";
import {
  afterFailure,
  passwordWindowMs,
  maxLinkAhead,
  maxLinkMs,
  passwordIterations,
  throttled,
  visitExpiry,
  type ThrottleRow,
} from "../../domain/share-link";
import { formatSecret } from "../../domain/secret";
import type { DueWork } from "../context";
import type { ActorCaller, Denied } from "../rpc";
import { selectLinkSweep, selectThrottle, selectVisitTicket } from "../storage/link-read";
import {
  deleteThrottle,
  deleteThrottles,
  deleteVisits,
  deleteVisitTicket,
  insertVisit,
  putLinkOn,
  putThrottle,
  putVisitTicket,
  setVisitOrigin,
  sweepLink,
  trimVisits,
  updateLinkExpiry,
  updateLinkOff,
  updateLinkPassword,
} from "../storage/link-write";
import { attributionOf, recordFact } from "./stored-events";
import { liveVisit, openLink, readLink, type StoredLink } from "./stored-link";
import { roleOf } from "./stored";

// The share link: its owner operations, the exchange of its secret and password for a
// visit, and the visit's entry onto the artifact's visitor origin, `view-<26>`. A visit is anonymous: nothing here names
// an actor but the owner who changed the link.

/** The link as its owner sees it. `secret` is null while it is off; the edge builds the URL. */
export type LinkState = {
  readonly enabled: boolean;
  readonly secret: string | null;
  readonly expiresAt: string | null;
  readonly password: boolean;
  readonly version: number;
};

type WriteError = Denied | { readonly error: "invalid-request"; readonly message: string };

const off: LinkState = {
  enabled: false,
  secret: null,
  expiresAt: null,
  password: false,
  version: 0,
};

/** Whether the link opens now: on, and not past its expiry. */
const opens = (
  link: StoredLink | undefined,
  now: string,
): link is StoredLink & { secret: string } =>
  link?.secret != null && (link.expiresAt === null || link.expiresAt > now);

/** An expired link reads as off to its owner too, as it does to a visitor. */
function stateOf(link: StoredLink | undefined): LinkState {
  if (link === undefined) return off;
  const live = opens(link, new Date().toISOString());
  return {
    enabled: live,
    secret: live ? link.secret : null,
    expiresAt: link.expiresAt,
    password: link.password !== null,
    version: link.version,
  };
}

const gate = (sql: SqlStorage, caller: ActorCaller) =>
  decideArtifact("grants.manage", roleOf(sql, caller), caller.credential, []);

const invalid = (message: string) =>
  ({ ok: false, error: { error: "invalid-request", message } }) as const;

export function getShareLink(sql: SqlStorage, caller: ActorCaller): Result<LinkState, Denied> {
  const auth = gate(sql, caller);
  if (!auth.ok) return auth;
  return { ok: true, value: stateOf(readLink(sql)) };
}

export type SetShareLinkInput = {
  readonly enabled: boolean;
  /** Undefined keeps the current expiry; null removes it. */
  readonly expiresAt?: string | null;
  /** Undefined keeps the current password; null removes it. Only with `enabled`. */
  readonly password?: string | null;
  /** Refuse the change unless the link ends it with a password. Only with `enabled`. */
  readonly requirePassword?: boolean;
};

/**
 * Turns the link on with a new secret at a higher version, or off, ending every visit, recording
 * the fact in the same transaction. Asking for the state it is in changes only the expiry. A
 * password sent with it is set in that same transaction, so the link never opens without it; its
 * derivation runs first, outside it, after the gate.
 */
export async function setShareLink(
  storage: DurableObjectStorage,
  caller: ActorCaller,
  input: SetShareLinkInput,
  lifetimes: Limits["lifetimes"],
): Promise<Result<LinkState, WriteError>> {
  const { sql } = storage;
  if (input.password !== undefined || input.requirePassword) {
    const before = gate(sql, caller);
    if (!before.ok) return before;
    if (!input.enabled) return invalid("A password is set only with the share link on.");
  }
  const stored = input.password === undefined ? undefined : await hashOf(input.password);
  return storage.transactionSync((): Result<LinkState, WriteError> => {
    const auth = gate(sql, caller);
    if (!auth.ok) return auth;
    const now = new Date();
    const at = now.toISOString();
    const link = readLink(sql);
    // Decided before any write, in the transaction that writes, so another owner's change since
    // the caller looked cannot leave the link open without the password it asked for.
    const keepsPassword = stored === undefined ? link?.password != null : stored !== null;
    if (input.requirePassword && !keepsPassword)
      return invalid("The share link has no password. Send one with it.");
    // The expiry an open link already has is kept as it is, even past a bound lowered since.
    const unchanged =
      opens(link, at) &&
      typeof input.expiresAt === "string" &&
      link.expiresAt !== null &&
      Date.parse(input.expiresAt) === Date.parse(link.expiresAt);
    if (input.expiresAt !== undefined && input.expiresAt !== null && !unchanged) {
      const ends = Date.parse(input.expiresAt);
      if (ends <= now.getTime() || ends > now.getTime() + maxLinkMs(lifetimes))
        return invalid(
          `expiresAt must be in the future and at most ${maxLinkAhead(lifetimes)} ahead, lifetimes.maxLinkSeconds.`,
        );
    }
    if (input.enabled) {
      if (opens(link, at)) {
        const expiresAt =
          input.expiresAt === undefined
            ? link.expiresAt
            : input.expiresAt && new Date(input.expiresAt).toISOString();
        if (expiresAt !== link.expiresAt) updateLinkExpiry(sql, expiresAt, caller.actor, at);
      } else {
        // A new link, off or expired before: it takes only the expiry asked for now, never one
        // already past, so it opens the moment it is on.
        const expiresAt = input.expiresAt ? new Date(input.expiresAt).toISOString() : null;
        putLinkOn(
          sql,
          {
            secret: formatSecret(crypto.getRandomValues(new Uint8Array(32))),
            version: (link?.version ?? 0) + 1,
            expiresAt,
          },
          caller.actor,
          at,
        );
        deleteVisits(sql);
        deleteThrottles(sql);
        recordFact(sql, attributionOf(caller), { type: "link.enabled", refs: {} });
      }
    } else if (link?.secret != null) {
      updateLinkOff(sql, caller.actor, at);
      deleteVisits(sql);
      deleteThrottles(sql);
      recordFact(sql, attributionOf(caller), { type: "link.disabled", refs: {} });
    }
    if (stored !== undefined) applyPassword(sql, caller, stored, at);
    return { ok: true, value: stateOf(readLink(sql)) };
  });
}

/** A new secret at a higher version: the old link and every visit through it end at once. */
export function resetShareLink(
  storage: DurableObjectStorage,
  caller: ActorCaller,
): Result<LinkState, WriteError> {
  const { sql } = storage;
  return storage.transactionSync((): Result<LinkState, WriteError> => {
    const auth = gate(sql, caller);
    if (!auth.ok) return auth;
    const link = readLink(sql);
    const at = new Date().toISOString();
    if (!opens(link, at)) return invalid("Turn the share link on before resetting it.");
    putLinkOn(
      sql,
      {
        secret: formatSecret(crypto.getRandomValues(new Uint8Array(32))),
        version: link.version + 1,
        expiresAt: link.expiresAt,
      },
      caller.actor,
      at,
    );
    deleteVisits(sql);
    deleteThrottles(sql);
    recordFact(sql, attributionOf(caller), { type: "link.reset", refs: {} });
    return { ok: true, value: stateOf(readLink(sql)) };
  });
}

const encoder = new TextEncoder();

/** PBKDF2-HMAC-SHA256 of `password`, 32 bytes. */
async function derive(password: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, [
    "deriveBits",
  ]);
  return new Uint8Array(
    await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256),
  );
}

/** Byte equality whose time depends only on the length, which is public. */
function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.byteLength === b.byteLength && crypto.subtle.timingSafeEqual(a, b);
}

/**
 * Sets or clears the link's password and raises its version, ending every visit, in one
 * transaction with its fact. The derivation runs first, outside it; the gate is checked on both
 * sides, so nobody without grants.manage makes the object derive.
 */
export async function setLinkPassword(
  storage: DurableObjectStorage,
  caller: ActorCaller,
  password: string | null,
): Promise<Result<LinkState, WriteError>> {
  const { sql } = storage;
  const before = gate(sql, caller);
  if (!before.ok) return before;
  if (!opens(readLink(sql), new Date().toISOString()))
    return invalid("Turn the share link on before setting a password.");
  const stored = await hashOf(password);
  return storage.transactionSync((): Result<LinkState, WriteError> => {
    const auth = gate(sql, caller);
    if (!auth.ok) return auth;
    const at = new Date().toISOString();
    if (!opens(readLink(sql), at))
      return invalid("Turn the share link on before setting a password.");
    applyPassword(sql, caller, stored, at);
    return { ok: true, value: stateOf(readLink(sql)) };
  });
}

type HashedPassword = {
  readonly hash: Uint8Array;
  readonly salt: Uint8Array;
  readonly iterations: number;
} | null;

/** The stored form of `password`, salted and derived; null stays null. */
async function hashOf(password: string | null): Promise<HashedPassword> {
  if (password === null) return null;
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return {
    hash: await derive(password, salt, passwordIterations),
    salt,
    iterations: passwordIterations,
  };
}

/**
 * Sets or clears the password inside the caller's transaction, raising its version and ending
 * every visit with its fact. Clearing a password that is not set changes nothing.
 */
function applyPassword(sql: SqlStorage, caller: ActorCaller, stored: HashedPassword, at: string) {
  if (stored === null && readLink(sql)?.password == null) return;
  updateLinkPassword(sql, stored, caller.actor, at);
  deleteVisits(sql);
  deleteThrottles(sql);
  recordFact(sql, attributionOf(caller), {
    type: stored === null ? "link.password.cleared" : "link.password.set",
    refs: {},
  });
}

/** What a browser presents to `/s/{id}`. */
export type ExchangeInput = {
  readonly secret: string;
  readonly password?: string;
  /** SHA-256 of the client's address as the throttle counts it; never `*`. */
  readonly client: string;
  /** The digest of a visit cookie the browser already holds for this artifact, if any. */
  readonly presented?: string;
  /** The digest of the cookie the edge will set if a new visit starts. */
  readonly visit: string;
};

export type ExchangeRefusal =
  /** A wrong secret, a link that is off and an expired link alike: no oracle. */
  | { readonly error: "not-found" }
  /** The secret matched and the link needs a password: missing, or wrong. */
  | { readonly error: "password"; readonly wrong: boolean }
  | { readonly error: "throttled"; readonly retryAt: string };

/** The visit the browser holds now: a new one when `started`, else the one it presented. */
export type ExchangeResult = Result<
  { readonly expiresAt: string; readonly started: boolean },
  ExchangeRefusal
>;

const notFound = { ok: false, error: { error: "not-found" } } as const;

const artifactClient = "*";

function throttleRow(row: Record<string, SqlStorageValue> | undefined): ThrottleRow | undefined {
  if (row === undefined) return undefined;
  const retry = row["retry_at"];
  return {
    failures: Number(row["failures"]),
    lastAt: Date.parse(String(row["last_at"])),
    ...(typeof retry === "string" ? { retryAt: Date.parse(retry) } : {}),
  };
}

function writeThrottle(sql: SqlStorage, client: string, row: ThrottleRow): void {
  putThrottle(sql, client, {
    failures: row.failures,
    retryAt: row.retryAt === undefined ? null : new Date(row.retryAt).toISOString(),
    lastAt: new Date(row.lastAt).toISOString(),
  });
}

/**
 * Starts a visit through `link` at `now`, ending expired ones and the oldest past
 * throttles.liveVisitsPerLink. Its expiry is stamped on the row, so a lifetime lowered later leaves
 * it as it is.
 */
function startVisit(
  sql: SqlStorage,
  link: StoredLink,
  digest: string,
  now: string,
  limits: Limits,
): string {
  trimVisits(sql, limits.throttles.liveVisitsPerLink, now);
  const expiresAt = new Date(
    visitExpiry(
      Date.parse(now),
      link.password !== null,
      link.expiresAt === null ? null : Date.parse(link.expiresAt),
      limits.lifetimes,
    ),
  ).toISOString();
  insertVisit(
    sql,
    { digest, linkVersion: link.version, passwordVersion: link.passwordVersion, expiresAt },
    now,
  );
  return expiresAt;
}

async function sameSecret(presented: string, stored: string): Promise<boolean> {
  const [a, b] = await Promise.all(
    [presented, stored].map(
      async (text) => new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(text))),
    ),
  );
  return a !== undefined && b !== undefined && sameBytes(a, b);
}

/**
 * Exchanges the link's secret, then its password, for a visit. The secret is
 * checked first, so a wrong one costs no derivation and counts nothing. A password attempt is
 * counted as a failure before deriving, so concurrent guesses cannot pass the throttle together,
 * and the count is taken back when it was right.
 */
export async function exchangeLink(
  storage: DurableObjectStorage,
  input: ExchangeInput,
  limits: Limits,
): Promise<ExchangeResult> {
  const { sql } = storage;
  const asked = new Date().toISOString();
  const link = openLink(sql, asked);
  if (link === undefined || !(await sameSecret(input.secret, link.secret))) return notFound;
  const held =
    input.presented === undefined
      ? undefined
      : liveVisit(sql, { cookie: "host", digest: input.presented }, asked);
  if (held !== undefined) return { ok: true, value: { expiresAt: held.expiresAt, started: false } };
  const start = (): ExchangeResult =>
    storage.transactionSync((): ExchangeResult => {
      const now = new Date().toISOString();
      const current = openLink(sql, now);
      if (
        current === undefined ||
        current.version !== link.version ||
        current.passwordVersion !== link.passwordVersion
      )
        return notFound;
      return {
        ok: true,
        value: { expiresAt: startVisit(sql, current, input.visit, now, limits), started: true },
      };
    });
  const started = async (): Promise<ExchangeResult> => {
    const result = start();
    if (result.ok) await sweepLinkBy(storage);
    return result;
  };
  const { password } = link;
  if (password === null) return started();
  if (input.password === undefined)
    return { ok: false, error: { error: "password", wrong: false } };

  /** The link as this exchange read it, unchanged: no reset or new password since. */
  const unchanged = () => {
    const current = openLink(sql, new Date().toISOString());
    return (
      current !== undefined &&
      current.version === link.version &&
      current.passwordVersion === link.passwordVersion
    );
  };
  const refused = storage.transactionSync((): ExchangeRefusal | undefined => {
    // A reset or a new password since the secret was checked forgot every count; this attempt
    // was at the old link and must not count against the new one.
    if (!unchanged()) return { error: "not-found" };
    const now = Date.now();
    const client = throttleRow(selectThrottle(sql, input.client));
    const artifact = throttleRow(selectThrottle(sql, artifactClient));
    const retryAt = throttled(client, artifact, now, limits.throttles);
    if (retryAt !== undefined)
      return { error: "throttled", retryAt: new Date(retryAt).toISOString() };
    const counted = afterFailure(client, artifact, now, limits.throttles);
    writeThrottle(sql, input.client, counted.client);
    writeThrottle(sql, artifactClient, counted.artifact);
    return undefined;
  });
  if (refused !== undefined)
    return refused.error === "not-found" ? notFound : { ok: false, error: refused };
  // The counted failure is committed; the alarm that forgets it is set before deriving, which may throw.
  await sweepLinkBy(storage);
  const derived = await derive(input.password, password.salt, password.iterations);
  if (!sameBytes(derived, password.hash))
    return { ok: false, error: { error: "password", wrong: true } };
  storage.transactionSync(() => {
    if (!unchanged()) return;
    deleteThrottle(sql, input.client);
    const artifact = throttleRow(selectThrottle(sql, artifactClient));
    if (artifact !== undefined && artifact.failures > 0)
      writeThrottle(sql, artifactClient, { ...artifact, failures: artifact.failures - 1 });
  });
  return started();
}

/** When the visit a host-origin cookie names ends, while it is live. */
export function visitEnds(sql: SqlStorage, digest: string): string | undefined {
  return liveVisit(sql, { cookie: "host", digest }, new Date().toISOString())?.expiresAt;
}

/** Records the visit's one entry ticket, replacing its last, while the visit is live. */
export async function mintVisitTicket(
  storage: DurableObjectStorage,
  visit: string,
  ticket: string,
): Promise<boolean> {
  const { sql } = storage;
  const minted = storage.transactionSync(() => {
    const now = new Date();
    const live = liveVisit(sql, { cookie: "host", digest: visit }, now.toISOString());
    if (live === undefined) return false;
    putVisitTicket(
      sql,
      ticket,
      live.digest,
      new Date(now.getTime() + ticketLifetimeMs).toISOString(),
    );
    return true;
  });
  if (minted) await sweepLinkBy(storage);
  return minted;
}

export type EnterVisitResult = Result<
  {
    readonly expiresAt: string;
    /** Whether the request already carried a live visit cookie on the visitor origin. */
    readonly wasLive: boolean;
  },
  { readonly error: "not-found" }
>;

/**
 * Spends a visit's ticket once and binds the cookie `/__bricole/enter` will set on the artifact's
 * visitor origin to that visit, replacing the one it had there.
 */
export function enterVisit(
  storage: DurableObjectStorage,
  ticket: string,
  origin: string,
  presented: string | undefined,
): EnterVisitResult {
  const { sql } = storage;
  return storage.transactionSync((): EnterVisitResult => {
    const now = new Date().toISOString();
    const wasLive =
      presented !== undefined &&
      liveVisit(sql, { cookie: "origin", digest: presented }, now) !== undefined;
    const row = selectVisitTicket(sql, ticket);
    if (row === undefined) return notFound;
    deleteVisitTicket(sql, ticket);
    const visit = String(row["visit"]);
    if (String(row["expires_at"]) <= now) return notFound;
    const live = liveVisit(sql, { cookie: "host", digest: visit }, now);
    if (live === undefined) return notFound;
    setVisitOrigin(sql, visit, origin);
    return { ok: true, value: { expiresAt: live.expiresAt, wasLive } };
  });
}

/**
 * Sweeps expired visits and tickets and throttle rows an hour past their last failure, and asks to
 * run again when the next one ends. Each check refuses an expired row anyway: this bounds storage.
 */
export const sweepShareLink: DueWork = async (context) => {
  const { sql } = context.storage;
  const now = Date.now();
  sweepLink(sql, new Date(now).toISOString(), new Date(now - passwordWindowMs).toISOString());
  return nextLinkSweep(sql);
};

/**
 * Sets the alarm for the first visit, ticket or throttle row to end, unless one is due sooner, so
 * a client address's digest is kept no longer than its hour. Called once each
 * such row is committed.
 */
async function sweepLinkBy(storage: DurableObjectStorage): Promise<void> {
  const at = nextLinkSweep(storage.sql);
  if (at === undefined) return;
  const alarm = await storage.getAlarm();
  if (alarm === null || alarm > at) await storage.setAlarm(at);
}

/** When the next visit, ticket or throttle row ends. */
function nextLinkSweep(sql: SqlStorage): number | undefined {
  const next = selectLinkSweep(sql);
  const times = [
    typeof next?.["ends"] === "string" ? Date.parse(next["ends"]) : undefined,
    typeof next?.["throttled"] === "string"
      ? Date.parse(next["throttled"]) + passwordWindowMs
      : undefined,
  ].filter((at): at is number => at !== undefined);
  return times.length === 0 ? undefined : Math.min(...times);
}
