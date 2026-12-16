// What a create command means once the catalog is read: which template, which folder, and what
// is still missing. Pure, so every message and its `Try:` line is tested without a terminal.
import { UsageError, command, shown, type Source, withoutAt } from "./args";
import { type Entry } from "./catalog";
import { nearest } from "./typed.generated";

/** The folder an example `Try:` line creates when the reader named none. */
export const exampleDir = "my-app";

export type Plan = { readonly dir?: string; readonly template?: Entry };

/**
 * Checks the folder and template typed against the catalog. parseCommand has refused a third
 * folder, and a second beside --template. On a terminal, a missing folder or template is left for
 * a prompt; without one it is a usage error that names the flag.
 */
export function plan(
  input: {
    readonly dirs: readonly string[];
    readonly at?: readonly number[];
    readonly template?: string;
    readonly from?: Source;
  },
  entries: readonly Entry[],
  argv: readonly string[],
  interactive: boolean,
): Plan {
  const names = entries.map((entry) => entry.name);
  const example = names[0];
  const listed = `Templates: ${names.join(", ")}.`;

  const [dir, second] = input.dirs;
  if (dir !== undefined && second !== undefined) {
    // `<template> <dir>`, the order of other creators, is offered as --template when the first
    // names one of the catalog's templates; otherwise the second folder is dropped.
    const flags = withoutAt(argv, input.at ?? []);
    throw new UsageError(
      `create-bricole takes one folder, so "${shown(second, "<dir>")}" is not understood.`,
      names.includes(dir)
        ? command([second, ...flags, "--template", dir])
        : command([dir, ...flags]),
    );
  }

  let template: Entry | undefined;
  if (input.template !== undefined) {
    template = entries.find((entry) => entry.name === input.template);
    if (template === undefined) {
      const guess = nearest(input.template, names);
      throw new UsageError(
        guess === undefined
          ? `No template is named "${shown(input.template)}". ${listed}`
          : `No template is named "${shown(input.template)}". Did you mean "${guess}"?`,
        // A typo must never suggest a write. List the same catalog, even for a pinned source.
        command(
          input.from
            ? ["--list", "--from", input.from.repository, "--ref", input.from.ref]
            : ["--list"],
        ),
      );
    }
  }

  if (interactive)
    return {
      ...(dir === undefined ? {} : { dir }),
      ...(template === undefined ? {} : { template }),
    };

  // An empty catalog has no template to offer, so no Try line names one.
  const fix =
    template === undefined && example === undefined
      ? undefined
      : command([
          ...(dir === undefined ? [exampleDir] : []),
          ...argv,
          ...(template === undefined && example !== undefined ? ["--template", example] : []),
        ]);
  if (dir === undefined && template === undefined)
    throw new UsageError(`Missing a folder and --template. ${listed}`, fix);
  if (template === undefined) throw new UsageError(`Missing --template. ${listed}`, fix);
  if (dir === undefined) throw new UsageError("Missing the folder to create.", fix);
  return { dir, template };
}
