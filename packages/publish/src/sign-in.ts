// A person's sign-in on this computer: the store `bricole login` writes, the lock that lets one run
// at a time renew it, and the credential every other command sends with it. The store lives in the
// user's own config folder, never a project's: its path comes from the home folder alone, because
// Bun loads a project's .env into the environment and a project file must not move it.
import { Database } from "bun:sqlite";
import { apiResource } from "@bricole/protocol";
import { constants, type Stats } from "node:fs";
import { lstat, mkdir, open, readdir, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { z } from "zod";
import { CliError, pasted, program, shown } from "./errors";
import { quietFetch } from "./quiet-fetch";

/**
 * A failure of the credential itself: the store, its lock or a renewal. It is raised before a
 * request is sent, or after the host refused one with 401, which ran nothing, so the request it
 * guards certainly made nothing. A request one of whose attempts may have reached the host turns
 * it into a plain CliError, which says nothing of the sort.
 */
export class SignInError extends CliError {}

/** The one store, beside other per-user configuration. */
export const signInStorePath = () => join(homedir(), ".config", "bricole", "sign-in.json");

const Entry = z.object({
  clientId: z.string().min(1),
  accessToken: z.string().min(1),
  accessExpiresAt: z.string().refine((at) => !Number.isNaN(Date.parse(at))),
  refreshToken: z.string().min(1),
  scopes: z.array(z.string()),
});
export type SignInEntry = z.infer<typeof Entry>;

/**
 * The store as read: each host's entry is kept as written, and checked only when that host is
 * used, so one malformed entry never blocks another host and is never lost when the store is
 * written again.
 */
const Store = z.object({ version: z.literal(1), hosts: z.record(z.string(), z.unknown()) });
type Store = z.infer<typeof Store>;

const emptyStore = (): Store => ({ version: 1, hosts: {} });

/** An access token this close to its end is renewed before it is sent. */
const renewWithinMs = 60_000;

const expiresSoon = (entry: SignInEntry, now = Date.now()) =>
  Date.parse(entry.accessExpiresAt) - now <= renewWithinMs;

const expired = (entry: SignInEntry, now = Date.now()) => Date.parse(entry.accessExpiresAt) <= now;

/** The store's own folder, `~/.config/bricole`. */
const folderOf = (path: string) => dirname(path);

/**
 * Why a file or folder of the store must not be used, in words that need no other context, or
 * undefined when it may. Windows keeps no POSIX owner or mode bits, so there only its type counts.
 */
function unsafeBecause(info: Stats, kind: "file" | "folder"): string | undefined {
  if (info.isSymbolicLink()) return "is a symbolic link";
  if (kind === "file" ? !info.isFile() : !info.isDirectory())
    return kind === "file" ? "is not a regular file" : "is not a folder";
  if (process.platform === "win32") return undefined;
  if (info.uid !== process.getuid?.()) return "belongs to another user";
  if ((info.mode & 0o077) !== 0) return otherUsers;
  const own = kind === "file" ? 0o600 : 0o700;
  if ((info.mode & own) !== own) return notYours;
  return undefined;
}

const otherUsers = "can be read or written by other users";
const notYours = "cannot be read and written by you";

function unsafeStore(path: string, because: string, kind: "file" | "folder" | "lock"): SignInError {
  const mode = because === otherUsers || because === notYours;
  const what = { file: "sign-in store", folder: "sign-in store's folder", lock: "sign-in lock" }[
    kind
  ];
  // Only a mode is fixed by a command; a link, another user's file or a non-file is for the reader.
  return new SignInError(
    `The ${what} ${shown(path)} ${because}, so bricole will not use it${mode ? "" : "; remove it and sign in again"}.`,
    {
      code: "sign-in-store-unsafe",
      try: mode ? `chmod ${kind === "folder" ? "700" : "600"} ${pasted(path)}` : null,
      exit: 2,
    },
  );
}

/** A file of the store's the system would not let this user open. */
const isDenied = (error: unknown) => codeOf(error) === "EACCES" || codeOf(error) === "EPERM";

const codeOf = (error: unknown) => (error as { code?: unknown } | undefined)?.code;

/**
 * Refuses the store's folder unless it is a real folder of the user's that no one else can enter;
 * true when it exists. `~/.config` above it is the user's to keep.
 */
async function folderChecked(path: string): Promise<boolean> {
  const folder = folderOf(path);
  let info: Stats;
  try {
    info = await lstat(folder);
  } catch (error) {
    if (codeOf(error) === "ENOENT") return false;
    if (isDenied(error)) throw unsafeStore(folder, notYours, "folder");
    throw error;
  }
  const because = unsafeBecause(info, "folder");
  if (because !== undefined) throw unsafeStore(folder, because, "folder");
  return true;
}

/**
 * The store's folder, made 0700 when absent, and checked as it is after that: a folder another
 * process made in between is judged, never used on trust.
 */
async function readyFolder(path: string): Promise<void> {
  if (await folderChecked(path)) return;
  await mkdir(folderOf(path), { recursive: true, mode: 0o700 });
  await folderChecked(path);
}

/**
 * The store moved aside under a name no earlier copy has, so a second recovery never overwrites
 * the first, then a new sign-in.
 */
const unreadable = (path: string) =>
  new SignInError(
    `The sign-in store ${shown(path)} is not one this version of bricole can read, so it is left as it is.`,
    {
      code: "sign-in-store-unreadable",
      try: `mv -n ${pasted(path)} ${pasted(`${path}.unreadable-${new Date().toISOString().replace(/\D/g, "")}`)} && ${program} login`,
      exit: 2,
    },
  );

/**
 * The store, refused when another user could have written or read it, or when it is not one this
 * version can read; only a store that does not exist reads as empty. Its type is checked before it
 * is opened, so a pipe is never opened; it is opened without following a link and without waiting,
 * and checked again on the open file, which is the one read.
 */
export async function readStore(path: string): Promise<Store> {
  if (!(await folderChecked(path))) return emptyStore();
  let before: Stats;
  try {
    before = await lstat(path);
  } catch (error) {
    if (codeOf(error) === "ENOENT") return emptyStore();
    if (isDenied(error)) throw unsafeStore(path, notYours, "file");
    throw error;
  }
  const first = unsafeBecause(before, "file");
  if (first !== undefined) throw unsafeStore(path, first, "file");
  const file = await open(
    path,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  ).catch((error: unknown) => {
    // O_NOFOLLOW refuses a link with ELOOP: one swapped in since the check.
    if (codeOf(error) === "ELOOP") throw unsafeStore(path, "is a symbolic link", "file");
    if (isDenied(error)) throw unsafeStore(path, notYours, "file");
    throw error;
  });
  try {
    // The open file decides: a renewal may have renamed a new store into place since the lstat.
    const because = unsafeBecause(await file.stat(), "file");
    if (because !== undefined) throw unsafeStore(path, because, "file");
    let parsed: unknown;
    try {
      parsed = JSON.parse(await file.readFile("utf8"));
    } catch {
      throw unreadable(path);
    }
    const store = Store.safeParse(parsed);
    if (!store.success) throw unreadable(path);
    return store.data;
  } finally {
    await file.close();
  }
}

/** `origin`'s entry in `store`, undefined when there is none, refused when it is malformed. */
export function entryOf(store: Store, origin: string, path: string): SignInEntry | undefined {
  if (!Object.hasOwn(store.hosts, origin)) return undefined;
  const entry = Entry.safeParse(store.hosts[origin]);
  if (entry.success) return entry.data;
  throw new SignInError(
    `The sign-in to ${origin} in ${shown(path)} is not one this version of bricole can read, so it is left as it is until a new sign-in replaces it.`,
    { code: "sign-in-store-unreadable", try: `${program} login`, exit: 2 },
  );
}

/** A fresh name for one of this run's temporary files. */
const nonce = () => `${process.pid}.${crypto.randomUUID()}`;

/**
 * A temporary copy of the store a run left between write and rename: exactly the name `nonce`
 * makes, a pid and a UUID between the store's name and `.tmp`, and nothing else.
 */
const isTemporary = (path: string, name: string) =>
  name.startsWith(`${basename(path)}.`) &&
  /^\.\d+\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.tmp$/.test(
    name.slice(basename(path).length),
  );

/**
 * Writes the store whole, under the lock: any temporary copy an earlier run left is removed, then
 * a 0600 file in the same folder is renamed over it, so a reader that takes no lock sees the old
 * store or the new one, never part of either.
 */
export async function writeStore(path: string, store: Store): Promise<void> {
  await readyFolder(path);
  for (const name of await readdir(folderOf(path)))
    if (isTemporary(path, name)) await rm(join(folderOf(path), name), { force: true });
  const temporary = `${path}.${nonce()}.tmp`;
  try {
    const file = await open(temporary, "wx", 0o600);
    try {
      await file.writeFile(`${JSON.stringify(store)}\n`);
    } finally {
      await file.close();
    }
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

/** How long a run waits for another's renewal before giving up. */
export const lockWaitMs = 15_000;

/** This process's own turns at each lock, so two of its credentials never wait on each other. */
const turns = new Map<string, Promise<unknown>>();

/**
 * Runs `work` holding the lock beside the store, so one run on this computer renews a sign-in at a
 * time: two renewals at once would both succeed, and the one written last could be the successor
 * the host no longer accepts. The lock is an exclusive transaction on a small SQLite file that
 * holds nothing, which the operating system releases the moment its process ends, however it ends.
 * A run waits up to `waitMs` from the moment it asks, queued behind this process's own turns
 * first, then gives up with `busy`.
 */
export async function withLock<T>(
  path: string,
  busy: () => CliError,
  work: () => Promise<T>,
  waitMs: number = lockWaitMs,
): Promise<T> {
  const deadline = Date.now() + waitMs;
  const previous = turns.get(path) ?? Promise.resolve();
  const mine = previous
    .catch(() => {})
    .then(() => {
      const left = deadline - Date.now();
      if (left <= 0) throw busy();
      return locked(path, busy, work, left);
    });
  turns.set(path, mine);
  try {
    return await mine;
  } finally {
    if (turns.get(path) === mine) turns.delete(path);
  }
}

async function locked<T>(
  path: string,
  busy: () => CliError,
  work: () => Promise<T>,
  waitMs: number,
): Promise<T> {
  await readyFolder(path);
  const lockPath = `${path}.lock`;
  // Judged as the store is, so a link or a pipe in its place is refused rather than followed or
  // waited on; made 0600 before SQLite opens it, which would make it readable by others.
  const existing = await lstat(lockPath).catch((error: unknown) => {
    if (codeOf(error) === "ENOENT") return undefined;
    if (isDenied(error)) throw unsafeStore(lockPath, notYours, "lock");
    throw error;
  });
  const because = existing === undefined ? undefined : unsafeBecause(existing, "file");
  if (because !== undefined) throw unsafeStore(lockPath, because, "lock");
  const made = await open(
    lockPath,
    constants.O_WRONLY |
      constants.O_CREAT |
      constants.O_APPEND |
      (constants.O_NOFOLLOW ?? 0) |
      (constants.O_NONBLOCK ?? 0),
    0o600,
  ).catch((error: unknown) => {
    if (codeOf(error) === "ELOOP") throw unsafeStore(lockPath, "is a symbolic link", "lock");
    if (isDenied(error)) throw unsafeStore(lockPath, notYours, "lock");
    throw error;
  });
  await made.close();
  const lock = new Database(lockPath);
  try {
    lock.exec(`PRAGMA busy_timeout = ${Math.max(0, Math.round(waitMs))}`);
    try {
      lock.exec("BEGIN EXCLUSIVE");
    } catch (error) {
      if (codeOf(error) === "SQLITE_BUSY" || /locked|busy/i.test(String(error))) throw busy();
      throw error;
    }
    try {
      return await work();
    } finally {
      lock.exec("COMMIT");
    }
  } finally {
    lock.close();
  }
}

/** What the host's token endpoint answers to a code or a refresh. */
export const TokenAnswer = z.object({
  access_token: z.string().min(1),
  expires_in: z.number().positive(),
  refresh_token: z.string().min(1).optional(),
  scope: z.string().optional(),
});
export type TokenAnswer = z.infer<typeof TokenAnswer>;

/** A refresh's outcome: new tokens, or the host saying the sign-in has ended. */
export type Renewal =
  | { readonly kind: "renewed"; readonly answer: TokenAnswer }
  | { readonly kind: "ended" };

/** The entry a token answer makes, keeping what the answer leaves out. */
export function entryFrom(
  answer: TokenAnswer,
  previous: Pick<SignInEntry, "clientId" | "scopes"> & { readonly refreshToken?: string },
  now = Date.now(),
): SignInEntry {
  const refreshToken = answer.refresh_token ?? previous.refreshToken;
  if (refreshToken === undefined)
    throw new SignInError(
      "The host signed you in but sent no refresh token, so the sign-in could not be kept.",
      { code: "failed", try: `${program} login`, exit: 1 },
    );
  return {
    clientId: previous.clientId,
    accessToken: answer.access_token,
    accessExpiresAt: new Date(now + answer.expires_in * 1000).toISOString(),
    refreshToken,
    scopes: answer.scope === undefined ? previous.scopes : answer.scope.split(" ").filter(Boolean),
  };
}

export const signedOut = (origin: string) =>
  new SignInError(
    `The sign-in to ${origin} has ended: it was disconnected, or went unused too long, and it is no longer kept on this computer.`,
    { code: "signed-out", try: `${program} login`, exit: 1 },
  );

const busyRenewing = (origin: string, again: string) => () =>
  new SignInError(
    `Another bricole run is renewing the sign-in to ${origin}, and it did not finish within ${lockWaitMs / 1000} seconds.`,
    { code: "sign-in-busy", try: again, exit: 1 },
  );

/**
 * The stored entry for `origin`, renewed under the lock unless `reuse` accepts what is stored now:
 * another run may have renewed it while this one waited. An ended sign-in is removed from the
 * store, and any other failure keeps it.
 */
export async function renewedEntry(
  path: string,
  origin: string,
  reuse: (stored: SignInEntry) => boolean,
  renew: (stored: SignInEntry) => Promise<Renewal>,
  again: string,
  waitMs: number = lockWaitMs,
): Promise<SignInEntry> {
  return withLock(
    path,
    busyRenewing(origin, again),
    async () => {
      const store = await readStore(path);
      const stored = entryOf(store, origin, path);
      if (stored === undefined) throw signedOut(origin);
      if (reuse(stored)) return stored;
      const outcome = await renew(stored);
      if (outcome.kind === "ended") {
        const { [origin]: _ended, ...rest } = store.hosts;
        await writeStore(path, { ...store, hosts: rest });
        throw signedOut(origin);
      }
      const next = entryFrom(outcome.answer, stored);
      await writeStore(path, { ...store, hosts: { ...store.hosts, [origin]: next } });
      return next;
    },
    waitMs,
  );
}

/**
 * Records a new sign-in for `origin` under the lock, replacing whatever was there for it, a
 * malformed entry included, and keeping every other host's as it was.
 */
export async function storeSignIn(
  path: string,
  origin: string,
  entry: SignInEntry,
  again: string,
): Promise<void> {
  await withLock(path, busyRenewing(origin, again), async () => {
    const store = await readStore(path);
    await writeStore(path, { ...store, hosts: { ...store.hosts, [origin]: entry } });
  });
}

/**
 * What a request is sent with. An agent token or a minted credential is one fixed string; a
 * sign-in is renewed before a request when it is about to end, and once after the host refuses it.
 */
export type Credential = {
  readonly kind: "token" | "sign-in";
  /** The bearer to send now. */
  readonly bearer: () => Promise<string>;
  /** After a 401 to `refused`, the bearer to send once more; absent where none can be had. */
  readonly renewed?: ((refused: string) => Promise<string>) | undefined;
};

export const fixedCredential = (token: string): Credential => ({
  kind: "token",
  bearer: async () => token,
});

/**
 * The stored sign-in as a credential. A run renews it at most once at a time, so a publish's
 * requests share one refresh.
 */
export function signInCredential(
  path: string,
  origin: string,
  entry: SignInEntry,
  renew: (stored: SignInEntry) => Promise<Renewal>,
  again: string,
): Credential {
  let current = entry;
  let pending: Promise<string> | undefined;
  const renewing = (reuse: (stored: SignInEntry) => boolean) =>
    (pending ??= renewedEntry(path, origin, reuse, renew, again)
      .then((next) => {
        current = next;
        return next.accessToken;
      })
      .finally(() => {
        pending = undefined;
      }));
  return {
    kind: "sign-in",
    bearer: async () =>
      expiresSoon(current) ? renewing((stored) => !expiresSoon(stored)) : current.accessToken,
    // The host refused this token: one another run stored since is sent once, if it has not ended.
    renewed: (refused) => renewing((stored) => stored.accessToken !== refused && !expired(stored)),
  };
}

/** How long one request about a sign-in may take. */
export const signInRequestMs = 10_000;

/** The host's authorization server, checked to be the host itself. */
const ServerMetadata = z.object({
  issuer: z.string(),
  authorization_endpoint: z.string(),
  token_endpoint: z.string(),
});
export type ServerMetadata = z.infer<typeof ServerMetadata>;

/**
 * The authorization server `origin` advertises, refused unless it is `origin` itself, so a code or
 * refresh token is only ever sent back to the host that issued it. An answer that is not a success,
 * a redirect included, is `unanswered`'s to word, and no answer at all is `unreached`'s, which
 * words it as any request that reaches no host.
 */
export async function authorizationServerOf(
  origin: string,
  unanswered: (why: string) => CliError,
  unreached: (error: unknown) => CliError,
): Promise<ServerMetadata> {
  const address = `${origin}/.well-known/oauth-authorization-server`;
  let response: Response;
  try {
    response = await quietFetch(address, {
      redirect: "manual",
      signal: AbortSignal.timeout(signInRequestMs),
    });
  } catch (error) {
    throw unreached(error);
  }
  if (!response.ok) throw unanswered(`the host answered ${response.status}`);
  const parsed = ServerMetadata.safeParse(await response.json().catch(() => undefined));
  const sameOrigin = (url: string) => URL.canParse(url) && new URL(url).origin === origin;
  if (
    !parsed.success ||
    parsed.data.issuer !== origin ||
    !sameOrigin(parsed.data.authorization_endpoint) ||
    !sameOrigin(parsed.data.token_endpoint)
  )
    throw new SignInError(
      `${origin} does not advertise itself as its own sign-in server, so bricole will not sign in there.`,
      { code: "unexpected-answer", try: `curl -sS ${address}`, exit: 1 },
    );
  return parsed.data;
}

/**
 * A form POST to the token endpoint. It carries a code and its verifier, or a refresh token, so a
 * redirect is never followed: it would carry them to another address.
 */
export const tokenRequest = (endpoint: string, form: Record<string, string>) =>
  quietFetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams(form),
    redirect: "manual",
    signal: AbortSignal.timeout(signInRequestMs),
  });

/**
 * Renews `stored` at the host's token endpoint. Only the endpoint itself saying, with a 4xx, that
 * the grant or client is gone ends the sign-in; no answer, a redirect, a server error or anything
 * else keeps it, for the next run to try. No answer is `unreached`'s to word, as any request that
 * reaches no host is, so its Try line is the one that fixes the connection.
 */
export function renewAtHost(
  origin: string,
  again: string,
  unreached: (error: unknown) => CliError,
) {
  const failed = (why: string) =>
    new SignInError(`Could not renew the sign-in to ${origin}, which is kept: ${why}.`, {
      code: "failed",
      try: again,
      exit: 1,
    });
  return async (stored: SignInEntry): Promise<Renewal> => {
    const { token_endpoint } = await authorizationServerOf(origin, failed, unreached);
    let response: Response;
    try {
      response = await tokenRequest(token_endpoint, {
        grant_type: "refresh_token",
        refresh_token: stored.refreshToken,
        client_id: stored.clientId,
        resource: apiResource(origin),
      });
    } catch (error) {
      throw unreached(error);
    }
    const body: unknown = await response.json().catch(() => undefined);
    if (response.ok) {
      const answer = TokenAnswer.safeParse(body);
      if (answer.success) return { kind: "renewed", answer: answer.data };
      throw failed("its answer is not one this version of bricole understands");
    }
    const code = (body as { error?: unknown } | undefined)?.error;
    if (
      response.status >= 400 &&
      response.status < 500 &&
      (code === "invalid_grant" || code === "invalid_client")
    )
      return { kind: "ended" };
    throw failed(`the host answered ${response.status}`);
  };
}
