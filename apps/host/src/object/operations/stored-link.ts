import { selectShareLink, selectVisit } from "../storage/link-read";

// The share link and its visits as the operations read them, parsed here before any
// operation trusts them. A visit holds the viewer role only while, in the same request, the link is
// on, unexpired, at the visit's link and password versions, and the visit itself is unexpired.

export type StoredPassword = {
  readonly hash: Uint8Array;
  readonly salt: Uint8Array;
  readonly iterations: number;
};

export type StoredLink = {
  /** Null while the link is off. */
  readonly secret: string | null;
  readonly version: number;
  readonly expiresAt: string | null;
  readonly password: StoredPassword | null;
  readonly passwordVersion: number;
};

function text(value: SqlStorageValue | undefined, what: string): string {
  if (typeof value !== "string") throw new Error(`the share link's ${what} is not text`);
  return value;
}

function count(value: SqlStorageValue | undefined, what: string, from = 0): number {
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= from) return value;
  throw new Error(`the share link's ${what} is not a whole number`);
}

function bytes(value: SqlStorageValue | undefined, what: string): Uint8Array {
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  throw new Error(`the share link's ${what} is not bytes`);
}

/** The link's row, or undefined while it was never turned on or the artifact is deleted. */
export function readLink(sql: SqlStorage): StoredLink | undefined {
  const row = selectShareLink(sql);
  if (row === undefined) return undefined;
  const hash = row["password_hash"];
  return {
    secret: row["secret"] === null ? null : text(row["secret"], "secret"),
    version: count(row["version"], "version", 1),
    expiresAt: row["expires_at"] === null ? null : text(row["expires_at"], "expiry"),
    password:
      hash === null
        ? null
        : {
            hash: bytes(hash, "password hash"),
            salt: bytes(row["password_salt"], "password salt"),
            iterations: count(row["password_iterations"], "password iterations", 1),
          },
    passwordVersion: count(row["password_version"], "password version"),
  };
}

/** The link when it is on and unexpired at `now`: what a visit and an exchange both need. */
export function openLink(
  sql: SqlStorage,
  now: string,
): (StoredLink & { secret: string }) | undefined {
  const link = readLink(sql);
  if (link === undefined || link.secret === null) return undefined;
  if (link.expiresAt !== null && link.expiresAt <= now) return undefined;
  return { ...link, secret: link.secret };
}

/** Which cookie names a visit: the host origin's, or the one on the artifact's visitor origin. */
export type VisitCookie = { readonly cookie: "host" | "origin"; readonly digest: string };

export type LiveVisit = { readonly digest: string; readonly expiresAt: string };

/** The visit `presented` names, while it still opens the artifact at `now`, else undefined. */
export function liveVisit(
  sql: SqlStorage,
  presented: VisitCookie,
  now: string,
): LiveVisit | undefined {
  const link = openLink(sql, now);
  if (link === undefined) return undefined;
  const row = selectVisit(sql, presented.cookie, presented.digest);
  if (row === undefined) return undefined;
  const expiresAt = text(row["expires_at"], "visit expiry");
  if (
    expiresAt <= now ||
    count(row["link_version"], "visit's link version", 1) !== link.version ||
    count(row["password_version"], "visit's password version") !== link.passwordVersion
  )
    return undefined;
  return { digest: text(row["digest"], "visit"), expiresAt };
}
