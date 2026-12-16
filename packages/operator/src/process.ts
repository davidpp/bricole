// The one place this package starts a child process. Every child (the builds, git, the pinned
// Wrangler in every mode) gets the shell's environment without the names an installation keeps as
// secrets, so a client secret exported for `deploy` reaches only the upload that needs it, through
// a secrets file. A test fails on any other `Bun.spawn` in src/, so a new child cannot skip this.
import { secretNames } from "./config";

type Env = Record<string, string | undefined>;

/** `env` (default: this process's) without any variable named like a secret, and without unset ones. */
export function withoutSecretNames(env: Env = process.env): Record<string, string> {
  return Object.fromEntries(
    Object.entries(env).filter(
      (entry): entry is [string, string] =>
        entry[1] !== undefined && !(secretNames as readonly string[]).includes(entry[0]),
    ),
  );
}

export function spawn<
  In extends Bun.SpawnOptions.Writable = "ignore",
  Out extends Bun.SpawnOptions.Readable = "pipe",
  Err extends Bun.SpawnOptions.Readable = "inherit",
>(command: string[], options: Bun.SpawnOptions.OptionsObject<In, Out, Err> = {}) {
  return Bun.spawn<In, Out, Err>(command, { ...options, env: withoutSecretNames(options.env) });
}

export function spawnSync<
  In extends Bun.SpawnOptions.Writable = "ignore",
  Out extends Bun.SpawnOptions.Readable = "pipe",
  Err extends Bun.SpawnOptions.Readable = "pipe",
>(command: string[], options: Bun.SpawnOptions.SpawnSyncOptions<In, Out, Err> = {}) {
  return Bun.spawnSync<In, Out, Err>(command, { ...options, env: withoutSecretNames(options.env) });
}
