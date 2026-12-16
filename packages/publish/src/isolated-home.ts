// For tests that run bricole as a child process: a throwaway home, so no run reads or writes this
// computer's sign-in, and a PATH whose first folder holds an `open` and an `xdg-open` that open
// nothing, note each address they were given in the home's `opened` file, and the names of the
// variables they were started with, one per line, in `opened-env`. Windows starts no such script,
// so a test that would start an opener there is skipped.
import { chmod, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

export type IsolatedHome = {
  readonly home: string;
  /** Exported to the child: HOME and PATH. */
  readonly env: { readonly HOME: string; readonly PATH: string };
  /** Where the store is under this home. */
  readonly store: string;
  readonly remove: () => Promise<void>;
};

/** Whether this system runs the stand-in openers; Windows would start its own browser instead. */
export const opensStandIns = process.platform !== "win32";

export async function isolatedHome(): Promise<IsolatedHome> {
  const home = await mkdtemp(join(tmpdir(), "bricole-home-"));
  const bin = join(home, "bin");
  await mkdir(bin);
  for (const name of ["open", "xdg-open"]) {
    const opener = join(bin, name);
    await Bun.write(
      opener,
      `#!/bin/sh\nprintf '%s\\n' "$*" >> "${join(home, "opened")}"\nenv | cut -d= -f1 > "${join(home, "opened-env")}"\n`,
    );
    await chmod(opener, 0o755);
  }
  return {
    home,
    env: { HOME: home, PATH: [bin, process.env["PATH"] ?? ""].join(delimiter) },
    store: join(home, ".config", "bricole", "sign-in.json"),
    remove: () => rm(home, { recursive: true, force: true }),
  };
}
