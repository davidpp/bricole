// The sign-in store and its lock, on real files in a throwaway folder, with the lock contended by
// real processes. A renewal here is a function that counts its calls: what the host answers to a
// refresh is proven against a real host.
import { afterEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CliError } from "./errors";
import {
  entryOf,
  readStore,
  renewedEntry,
  signInCredential,
  storeSignIn,
  withLock,
  writeStore,
  type Renewal,
  type SignInEntry,
} from "./sign-in";

const origin = "https://bricole.example.invalid";
const other = "https://other.example.invalid";
const folders: string[] = [];
const children: Bun.Subprocess[] = [];
afterEach(async () => {
  for (const child of children.splice(0)) child.kill("SIGKILL");
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true });
});

/** A store path in a fresh folder, as `<home>/.config/bricole/sign-in.json` would be. */
async function storePath(): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), "bricole-store-"));
  folders.push(folder);
  return join(folder, "bricole", "sign-in.json");
}

const entry = (accessToken: string, inMs: number): SignInEntry => ({
  clientId: "fictional-cli-client",
  accessToken,
  accessExpiresAt: new Date(Date.now() + inMs).toISOString(),
  refreshToken: `refresh-for-${accessToken}`,
  scopes: ["bricole:read"],
});

const storeOf = (value: SignInEntry) => ({ version: 1 as const, hosts: { [origin]: value } });

/** A renewal that answers a new access token each time, and counts how often it ran. */
function counting(delayMs = 0) {
  let calls = 0;
  const renew = async (): Promise<Renewal> => {
    calls++;
    await Bun.sleep(delayMs);
    return {
      kind: "renewed",
      answer: { access_token: `renewed-${calls}`, expires_in: 3600, refresh_token: `r-${calls}` },
    };
  };
  return { renew, calls: () => calls };
}

const busy = () => new CliError("Busy.", { code: "sign-in-busy", try: null, exit: 1 });

const failure = (error: unknown) => (error instanceof CliError ? error.failure : error);

const accessTokenOf = async (path: string, host = origin) =>
  entryOf(await readStore(path), host, path)?.accessToken;

/**
 * Another bricole process renewing `origin`'s sign-in through the same code: it prints `renewing`
 * once it holds the lock, takes `holdMs` to renew to `token`, and prints how it ended.
 */
function renewingProcess(path: string, token: string, holdMs: number, waitMs = 15_000) {
  const script = `
    import { renewedEntry } from "./sign-in";
    const ended = await renewedEntry(
      ${JSON.stringify(path)},
      ${JSON.stringify(origin)},
      () => false,
      async () => {
        console.log("renewing");
        await Bun.sleep(${holdMs});
        return { kind: "renewed", answer: { access_token: ${JSON.stringify(token)}, expires_in: 3600 } };
      },
      "again",
      ${waitMs},
    ).then((next) => "renewed " + next.accessToken, (error) => "gave up " + error.failure?.code);
    console.log(ended);
  `;
  const child = Bun.spawn([process.execPath, "-e", script], {
    cwd: import.meta.dir,
    stdout: "pipe",
    stderr: "inherit",
  });
  children.push(child);
  const reader = child.stdout.getReader();
  const decoder = new TextDecoder();
  let buffered = "";
  /** The next line the process prints. */
  const line = async (): Promise<string> => {
    for (;;) {
      const end = buffered.indexOf("\n");
      if (end >= 0) {
        const next = buffered.slice(0, end);
        buffered = buffered.slice(end + 1);
        return next;
      }
      const { value, done } = await reader.read();
      if (done) return buffered;
      buffered += decoder.decode(value);
    }
  };
  return { child, line };
}

/** POSIX signals stop and kill the holders, and POSIX modes guard the store; Windows has neither. */
const posix = process.platform !== "win32";

test("the store is written 0600 in a 0700 folder, and read back", async () => {
  const path = await storePath();
  await writeStore(path, storeOf(entry("fictional-access", 3_600_000)));
  expect((await stat(path)).mode & 0o777).toBe(0o600);
  expect((await stat(join(path, ".."))).mode & 0o777).toBe(0o700);
  expect(await accessTokenOf(path)).toBe("fictional-access");
});

test.skipIf(!posix)(
  "a store others can read, a link, or no store at all: refused, refused, empty",
  async () => {
    const path = await storePath();
    expect(await readStore(path)).toEqual({ version: 1, hosts: {} });
    await writeStore(path, storeOf(entry("fictional-access", 3_600_000)));
    await chmod(path, 0o644);
    expect(await readStore(path).catch(failure)).toEqual({
      code: "sign-in-store-unsafe",
      try: `chmod 600 ${path}`,
      exit: 2,
    });
    const linked = join(path, "..", "linked.json");
    await chmod(path, 0o600);
    await symlink(path, linked);
    expect(await readStore(linked).catch(failure)).toMatchObject({
      code: "sign-in-store-unsafe",
      try: null,
      exit: 2,
    });
  },
);

test.skipIf(!posix)("a pipe in the store's place is refused without being read", async () => {
  const path = await storePath();
  await mkdir(join(path, ".."), { recursive: true, mode: 0o700 });
  expect(spawnSync("mkfifo", ["-m", "600", path]).status).toBe(0);
  // Opening a pipe for reading would wait for a writer that never comes: the test would hang.
  const refused = await readStore(path).catch((error: unknown) => error);
  expect((refused as CliError).message).toBe(
    `The sign-in store ${path} is not a regular file, so bricole will not use it; remove it and sign in again.`,
  );
  expect((refused as CliError).failure).toEqual({
    code: "sign-in-store-unsafe",
    try: null,
    exit: 2,
  });
});

test.skipIf(!posix)(
  "the store's folder must be the user's own, closed to others, and no link",
  async () => {
    const path = await storePath();
    const folder = join(path, "..");
    await writeStore(path, storeOf(entry("fictional-access", 3_600_000)));
    await chmod(folder, 0o755);
    for (const use of [
      () => readStore(path),
      () => storeSignIn(path, origin, entry("next", 3_600_000), "again"),
    ])
      expect(await use().catch(failure)).toEqual({
        code: "sign-in-store-unsafe",
        try: `chmod 700 ${folder}`,
        exit: 2,
      });
    await chmod(folder, 0o700);
    const linked = join(folder, "..", "linked");
    await symlink(folder, linked);
    expect(await readStore(join(linked, "sign-in.json")).catch(failure)).toMatchObject({
      code: "sign-in-store-unsafe",
      try: null,
    });
  },
);

test("a store this version cannot read is refused and left as it was", async () => {
  const path = await storePath();
  await writeStore(path, storeOf(entry("fictional-access", 3_600_000)));
  for (const text of ["{not json", JSON.stringify({ version: 2, hosts: {} }), "[]"]) {
    await writeFile(path, text, { mode: 0o600 });
    const refused = await readStore(path).catch((error: unknown) => error);
    expect((refused as CliError).message).toBe(
      `The sign-in store ${path} is not one this version of bricole can read, so it is left as it is.`,
    );
    expect((refused as CliError).failure).toMatchObject({
      code: "sign-in-store-unreadable",
      exit: 2,
    });
    // Moved aside under a name no earlier copy has, never over one, then signed in again.
    expect((refused as CliError).failure.try).toMatch(
      new RegExp(
        `^mv -n ${path.replaceAll(".", "\\.")} ${path.replaceAll(".", "\\.")}\\.unreadable-\\d{17} && bunx bricole login$`,
      ),
    );
    // A login does not write over it either.
    expect(
      await storeSignIn(path, origin, entry("next", 3_600_000), "again").catch(failure),
    ).toMatchObject({ code: "sign-in-store-unreadable" });
    expect(await Bun.file(path).text()).toBe(text);
  }
});

test("a malformed entry blocks only its own host, and a login replaces it", async () => {
  const path = await storePath();
  const malformed = { clientId: "fictional-cli-client", accessToken: 7 };
  await mkdir(join(path, ".."), { recursive: true, mode: 0o700 });
  await writeFile(
    path,
    JSON.stringify({
      version: 1,
      hosts: { [origin]: entry("good", 3_600_000), [other]: malformed },
    }),
    { mode: 0o600 },
  );
  await chmod(path, 0o600);
  expect(await accessTokenOf(path)).toBe("good");
  const refused = await accessTokenOf(path, other).catch((error: unknown) => error);
  expect((refused as CliError).message).toBe(
    `The sign-in to ${other} in ${path} is not one this version of bricole can read, so it is left as it is until a new sign-in replaces it.`,
  );
  expect((refused as CliError).failure).toEqual({
    code: "sign-in-store-unreadable",
    try: "bunx bricole login",
    exit: 2,
  });
  // Renewing the good host keeps the other host's entry as it was written.
  const { renew } = counting();
  await renewedEntry(path, origin, () => false, renew, "again");
  expect((await readStore(path)).hosts[other]).toEqual(malformed);
  await storeSignIn(path, other, entry("replaced", 3_600_000), "again");
  expect(await accessTokenOf(path, other)).toBe("replaced");
  expect(await accessTokenOf(path)).toBe("renewed-1");
});

test("a temporary copy a run left behind is removed by the next write, and nothing else", async () => {
  const path = await storePath();
  await writeStore(path, storeOf(entry("fictional-access", 3_600_000)));
  const folder = join(path, "..");
  await writeFile(`${path}.4242.${crypto.randomUUID()}.tmp`, "{}", { mode: 0o600 });
  const kept = [
    "notes.tmp",
    "sign-in.json.backup.tmp",
    "sign-in.json.4242.left-behind.tmp",
    "sign-in.json.unreadable-20261211000000000",
  ];
  for (const name of kept) await writeFile(join(folder, name), "kept", { mode: 0o600 });
  await writeStore(path, storeOf(entry("next", 3_600_000)));
  expect((await readdir(folder)).toSorted()).toEqual([...kept, "sign-in.json"].toSorted());
});

test.skipIf(!posix)(
  "a store its owner cannot open is refused as the store, not as a failure",
  async () => {
    const path = await storePath();
    await writeStore(path, storeOf(entry("fictional-access", 3_600_000)));
    await chmod(path, 0o200);
    expect(await readStore(path).catch(failure)).toEqual({
      code: "sign-in-store-unsafe",
      try: `chmod 600 ${path}`,
      exit: 2,
    });
    await chmod(path, 0o600);
    await chmod(join(path, ".."), 0o300);
    expect(await readStore(path).catch(failure)).toEqual({
      code: "sign-in-store-unsafe",
      try: `chmod 700 ${join(path, "..")}`,
      exit: 2,
    });
    await chmod(join(path, ".."), 0o700);
  },
);

test.skipIf(!posix)(
  "a link or a pipe in the lock's place is refused, never followed or waited on",
  async () => {
    const path = await storePath();
    await writeStore(path, storeOf(entry("about-to-end", 30_000)));
    const { renew, calls } = counting();
    const target = join(path, "..", "elsewhere.lock");
    await writeFile(target, "", { mode: 0o600 });
    await symlink(target, `${path}.lock`);
    expect(await renewedEntry(path, origin, () => false, renew, "again").catch(failure)).toEqual({
      code: "sign-in-store-unsafe",
      try: null,
      exit: 2,
    });
    await rm(`${path}.lock`);
    expect(spawnSync("mkfifo", ["-m", "600", `${path}.lock`]).status).toBe(0);
    const refused = await renewedEntry(path, origin, () => false, renew, "again").catch(
      (error: unknown) => error,
    );
    expect((refused as CliError).message).toBe(
      `The sign-in lock ${path}.lock is not a regular file, so bricole will not use it; remove it and sign in again.`,
    );
    expect(calls()).toBe(0);
  },
);

test.skipIf(!posix)(
  "time queued behind this process's own turn counts against the wait",
  async () => {
    const path = await storePath();
    await writeStore(path, storeOf(entry("about-to-end", 30_000)));
    const holder = renewingProcess(path, "holder-renewed", 1_000);
    expect(await holder.line()).toBe("renewing");
    holder.child.kill("SIGSTOP");
    // Two turns of this process, each allowed 600 ms from the moment it asked: the first waits on
    // the stopped holder and gives up, and the second, queued behind it, has no time left.
    const started = Date.now();
    const turns = [1, 2].map(() => withLock(path, busy, async () => "held", 600).catch(failure));
    expect(await Promise.all(turns)).toEqual([
      { code: "sign-in-busy", try: null, exit: 1 },
      { code: "sign-in-busy", try: null, exit: 1 },
    ]);
    expect(Date.now() - started).toBeLessThan(1_100);
    holder.child.kill("SIGCONT");
    expect(await holder.line()).toBe("renewed holder-renewed");
  },
  15_000,
);

test.skipIf(!posix)("the lock is free the moment the process holding it is killed", async () => {
  const path = await storePath();
  await writeStore(path, storeOf(entry("about-to-end", 30_000)));
  const holder = renewingProcess(path, "never-written", 60_000);
  expect(await holder.line()).toBe("renewing");
  holder.child.kill("SIGKILL");
  await holder.child.exited;
  const { renew, calls } = counting();
  const started = Date.now();
  const next = await renewedEntry(path, origin, () => false, renew, "again", 1_000);
  expect(Date.now() - started).toBeLessThan(500);
  expect(next.accessToken).toBe("renewed-1");
  expect(calls()).toBe(1);
  expect(await accessTokenOf(path)).toBe("renewed-1");
});

test.skipIf(!posix)(
  "a waiter gives up on a stopped holder, which resumes and writes its own renewal alone",
  async () => {
    const path = await storePath();
    await writeStore(path, storeOf(entry("about-to-end", 30_000)));
    const holder = renewingProcess(path, "holder-renewed", 300);
    expect(await holder.line()).toBe("renewing");
    holder.child.kill("SIGSTOP");
    const waiter = renewingProcess(path, "waiter-renewed", 0, 700);
    // The waiter never holds the lock, so it never starts renewing.
    expect(await waiter.line()).toBe("gave up sign-in-busy");
    expect(await waiter.child.exited).toBe(0);
    expect(await accessTokenOf(path)).toBe("about-to-end");
    holder.child.kill("SIGCONT");
    expect(await holder.line()).toBe("renewed holder-renewed");
    expect(await accessTokenOf(path)).toBe("holder-renewed");
  },
  10_000,
);

test.skipIf(!posix)(
  "inside the lock the store is read again, and a token another process renewed is used",
  async () => {
    const path = await storePath();
    await writeStore(path, storeOf(entry("about-to-end", 30_000)));
    const holder = renewingProcess(path, "renewed-elsewhere", 200);
    expect(await holder.line()).toBe("renewing");
    const { renew, calls } = counting();
    const credential = signInCredential(
      path,
      origin,
      entry("about-to-end", 30_000),
      renew,
      "again",
    );
    expect(await credential.bearer()).toBe("renewed-elsewhere");
    expect(calls()).toBe(0);
    expect(await holder.line()).toBe("renewed renewed-elsewhere");
  },
);

test("runs that renew at once renew once, and each gets the renewed token", async () => {
  const path = await storePath();
  await writeStore(path, storeOf(entry("about-to-end", 30_000)));
  const { renew, calls } = counting(50);
  const runs = Array.from({ length: 8 }, () =>
    signInCredential(path, origin, entry("about-to-end", 30_000), renew, "again").bearer(),
  );
  expect(new Set(await Promise.all(runs))).toEqual(new Set(["renewed-1"]));
  expect(calls()).toBe(1);
  expect((await readStore(path)).hosts[origin]).toMatchObject({
    accessToken: "renewed-1",
    refreshToken: "r-1",
    clientId: "fictional-cli-client",
  });
});

test("a token with time left is sent as stored; after a 401 it is renewed all the same", async () => {
  const path = await storePath();
  await writeStore(path, storeOf(entry("still-good", 3_600_000)));
  const { renew, calls } = counting();
  const credential = signInCredential(path, origin, entry("still-good", 3_600_000), renew, "again");
  expect(await credential.bearer()).toBe("still-good");
  expect(calls()).toBe(0);
  expect(await credential.renewed?.("still-good")).toBe("renewed-1");
  expect(await credential.bearer()).toBe("renewed-1");
});

test("after a 401, a replacement another run stored is resent as it is while it lasts", async () => {
  const path = await storePath();
  // Another run renewed already; its token ends in 30 seconds, sooner than a request would renew.
  await writeStore(path, storeOf(entry("replaced-elsewhere", 30_000)));
  const { renew, calls } = counting();
  const credential = signInCredential(path, origin, entry("refused", 3_600_000), renew, "again");
  expect(await credential.renewed?.("refused")).toBe("replaced-elsewhere");
  expect(calls()).toBe(0);
  // One that has ended is renewed instead.
  await writeStore(path, storeOf(entry("ended-elsewhere", -1_000)));
  expect(await credential.renewed?.("replaced-elsewhere")).toBe("renewed-1");
  expect(calls()).toBe(1);
});

test("an ended sign-in is removed and says so; a failed renewal keeps it", async () => {
  const path = await storePath();
  await writeStore(path, {
    version: 1,
    hosts: { [origin]: entry("ended", 0), [other]: entry("other", 0) },
  });
  const ended = await renewedEntry(
    path,
    origin,
    () => false,
    async () => ({ kind: "ended" }),
    "again",
  ).catch((error: unknown) => error);
  expect(ended).toBeInstanceOf(CliError);
  expect((ended as CliError).message).toBe(
    `The sign-in to ${origin} has ended: it was disconnected, or went unused too long, and it is no longer kept on this computer.`,
  );
  expect((ended as CliError).failure).toEqual({
    code: "signed-out",
    try: "bunx bricole login",
    exit: 1,
  });
  expect(Object.keys((await readStore(path)).hosts)).toEqual([other]);

  const failed = await renewedEntry(
    path,
    other,
    () => false,
    async () => {
      throw new CliError("Fictional.", { code: "failed", try: "again", exit: 1 });
    },
    "again",
  ).catch(failure);
  expect(failed).toMatchObject({ code: "failed" });
  expect(await accessTokenOf(path, other)).toBe("other");
});
