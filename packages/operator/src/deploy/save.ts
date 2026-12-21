import { applyEdits, modify } from "jsonc-parser";
import { lstat, readFile, rename, rm, writeFile } from "node:fs/promises";
import { identityWorker, parseConfig } from "../config";
import { shown } from "../program";

/** Save each ID before the next Cloudflare write, so an interrupted install can resume. */
export async function prepareSave(path: string, original: string) {
  const file = shown(path);
  let expected = original;
  async function unchanged() {
    const info = await lstat(path);
    if (!info.isFile() || info.nlink !== 1)
      throw new Error(
        `--save requires a regular, unlinked operator file. Use ${file} without --save and add the IDs by hand.`,
      );
    if ((await readFile(path, "utf8")) !== expected)
      throw new Error(`${file} changed during deployment.`);
    return info.mode;
  }

  const mode = await unchanged();
  const worker = identityWorker(parseConfig(original));
  return async (field: "oauthKv" | "database", id: string) => {
    const parent = field === "oauthKv" ? "resources" : worker?.path;
    if (!parent) throw new Error("No identity Worker to save the D1 ID for.");
    const keys = [...parent.split("."), field];
    const temp = `${path}.${crypto.randomUUID()}.tmp`;
    try {
      const next = applyEdits(
        expected,
        modify(expected, keys, id, {
          formattingOptions: { insertSpaces: true, tabSize: 2 },
        }),
      );
      const parsed = parseConfig(next);
      if (
        (field === "oauthKv"
          ? parsed.resources?.oauthKv
          : identityWorker(parsed)?.service.database) !== id
      )
        throw new Error("The saved ID did not round-trip.");
      await writeFile(temp, next, { flag: "wx", mode: mode & 0o777 });
      await unchanged();
      await rename(temp, path);
      expected = next;
    } catch (cause) {
      throw new Error(
        `Could not save ${keys.join(".")} in ${file}. Check for edits or permissions, add the printed ID by hand, then run plan --new again.`,
        { cause },
      );
    } finally {
      await rm(temp, { force: true });
    }
  };
}
