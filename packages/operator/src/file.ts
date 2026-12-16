// Reading the operator file every command but init and login starts from, with errors that name
// the file and say what to run, rather than a system error or a stack.
import { stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { ConfigError, parseConfig, type Config } from "./config";
import { defaultConfig, program, pasted, shown, usageError } from "./program";

/** The parsed file at `path`, for `command` (as in `check` or `admin actor list`). */
export async function readOperatorFile(path: string, command: string): Promise<Config> {
  return (await readOperatorSource(path, command)).config;
}

export async function readOperatorSource(path: string, command: string) {
  const isDefault = path === resolve(defaultConfig);
  const found = await stat(path).catch(() => undefined);
  if (found === undefined)
    throw isDefault
      ? usageError(
          `No ${defaultConfig} in this folder; name the operator file with --config, or write one with init.`,
          `${program} init`,
        )
      : usageError(`No operator file at ${shown(path)}.`, `${program} init ${pasted(shown(path))}`);
  if (found.isDirectory())
    throw usageError(
      `${shown(path)} is a folder, not an operator file.`,
      `${program} ${command} --config ${pasted(shown(join(path, defaultConfig)))}`,
    );
  try {
    const text = await Bun.file(path).text();
    return { text, config: parseConfig(text) };
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    throw usageError(
      `${shown(path)} is not a valid operator file. Correct the following:\n${error.message}`,
    );
  }
}
