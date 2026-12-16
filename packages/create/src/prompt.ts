// The two questions asked on a terminal: which template, and which folder.
// Each has a flag or positional that skips it. Plain text; colour only when NO_COLOR is unset.
import { emitKeypressEvents } from "node:readline";
import { createInterface } from "node:readline/promises";

/** The prompt was abandoned with Ctrl-C or Escape. */
export class Cancelled extends Error {}

const { stdin, stdout } = process;
const colour = process.env["NO_COLOR"] === undefined || process.env["NO_COLOR"] === "";
const paint = (code: number, text: string) => (colour ? `\x1b[${code}m${text}\x1b[0m` : text);
const bold = (text: string) => paint(1, text);
const cyan = (text: string) => paint(36, text);
const dim = (text: string) => paint(2, text);

/** Prompting needs a person at both ends: stdin and stdout are terminals. */
export const interactive = (): boolean => stdin.isTTY === true && stdout.isTTY === true;

/** A line of at most the terminal's width, so the redraw below never wraps. */
function fitted(text: string): string {
  const width = (stdout.columns ?? 80) - 1;
  return text.length <= width ? text : `${text.slice(0, width - 1)}…`;
}

/** Writes the option lines again over the ones last written. */
function redraw(lines: readonly string[]): void {
  stdout.write(`\x1b[${lines.length}A`);
  for (const line of lines) stdout.write(`\x1b[2K${line}\n`);
}

/**
 * Picks one option with the arrow keys (or j and k) and Enter. Each option is one line: its name,
 * then a short description. The answered question collapses to one line.
 */
export async function select(
  question: string,
  options: readonly { readonly name: string; readonly hint: string }[],
): Promise<string> {
  const width = Math.max(...options.map((option) => option.name.length));
  let chosen = 0;
  const lines = () =>
    options.map((option, at) => {
      const line = fitted(
        `${at === chosen ? ">" : " "} ${option.name.padEnd(width)}  ${option.hint}`,
      );
      return at === chosen ? cyan(line) : line;
    });
  stdout.write(`${bold("?")} ${question}\n${lines().join("\n")}\n`);
  emitKeypressEvents(stdin);
  stdin.setRawMode(true);
  stdin.resume();
  try {
    return await new Promise<string>((done, fail) => {
      const onKey = (_: string | undefined, key: { name?: string; ctrl?: boolean } | undefined) => {
        const name = key?.name;
        if ((key?.ctrl === true && name === "c") || name === "escape") {
          stdin.off("keypress", onKey);
          fail(new Cancelled());
        } else if (name === "up" || name === "k") {
          chosen = (chosen + options.length - 1) % options.length;
          redraw(lines());
        } else if (name === "down" || name === "j") {
          chosen = (chosen + 1) % options.length;
          redraw(lines());
        } else if (name === "return" || name === "enter") {
          stdin.off("keypress", onKey);
          // Replace the question and its options with the answer.
          stdout.write(`\x1b[${options.length + 1}A\x1b[0J`);
          stdout.write(`${bold("?")} ${question} ${cyan(options[chosen]!.name)}\n`);
          done(options[chosen]!.name);
        }
      };
      stdin.on("keypress", onKey);
    });
  } finally {
    stdin.setRawMode(false);
    stdin.pause();
  }
}

/** Asks for one line of text; an empty answer takes the default shown in brackets. */
export async function ask(question: string, fallback: string): Promise<string> {
  const lines = createInterface({ input: stdin, output: stdout });
  const cancelled = new Promise<never>((_, fail) =>
    lines.once("SIGINT", () => fail(new Cancelled())),
  );
  try {
    const answer = await Promise.race([
      lines.question(`${bold("?")} ${question} ${dim(`(${fallback})`)} `),
      cancelled,
    ]);
    return answer.trim() === "" ? fallback : answer.trim();
  } finally {
    lines.close();
  }
}
