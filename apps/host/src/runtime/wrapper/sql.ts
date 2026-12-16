import { ceilings, formatBytes } from "@bricole/protocol/limits";

// What a migration file may hold: SQLite SQL, each statement within Durable Object SQLite's
// statement ceiling, with no statement of its own that opens, ends or nests a transaction, because
// the platform owns the transaction, and no PRAGMA defer_foreign_keys, which the runner sets.
// Comments are allowed, and so are drizzle-kit's `--> statement-breakpoint` lines and its PRAGMA
// foreign_keys lines.

/** Durable Object SQLite's statement limit, in bytes of UTF-8. */
export const statementBytes = ceilings.doStatementBytes.value;

const transactionWords = new Set(["begin", "commit", "end", "rollback", "savepoint", "release"]);

/**
 * One statement: its words, lowercased, with every quoted string or name as "name"; the same
 * words with each quoted one as its unquoted value, which is what SQLite reads a name as, and
 * with each `.` and `(` kept, so a schema prefix and an argument stay apart from a name; and its
 * text.
 */
type Statement = {
  readonly words: readonly string[];
  readonly values: readonly string[];
  readonly text: string;
};

/**
 * The file's statements, split at the semicolons that end them: not inside a string, a quoted
 * name or a comment, and not inside a trigger's BEGIN … END body, where CASE … END nests.
 */
export function statements(sql: string): Statement[] {
  const found: Statement[] = [];
  let start = 0;
  let words: string[] = [];
  let values: string[] = [];
  let inTrigger = false;
  let inBody = false;
  let afterBodySemicolon = false;
  let index = 0;
  const end = (at: number) => {
    const text = sql.slice(start, at).trim();
    if (words.length > 0) found.push({ words, values, text });
    start = at + 1;
    words = [];
    values = [];
    inTrigger = false;
    inBody = false;
    afterBodySemicolon = false;
  };
  while (index < sql.length) {
    const char = sql[index]!;
    const next = sql[index + 1];
    if (char === "-" && next === "-") {
      const newline = sql.indexOf("\n", index);
      index = newline === -1 ? sql.length : newline + 1;
    } else if (char === "/" && next === "*") {
      const close = sql.indexOf("*/", index + 2);
      index = close === -1 ? sql.length : close + 2;
    } else if (char === "'" || char === '"' || char === "`" || char === "[") {
      const closer = char === "[" ? "]" : char;
      let at = index + 1;
      for (;;) {
        const close = sql.indexOf(closer, at);
        if (close === -1) {
          at = sql.length;
          break;
        }
        // A quote written twice is the quote itself, inside the same string or name.
        if (closer !== "]" && sql[close + 1] === closer) at = close + 2;
        else {
          at = close + 1;
          break;
        }
      }
      afterBodySemicolon = false;
      words.push("name");
      const inner = sql.slice(index + 1, sql[at - 1] === closer ? at - 1 : at);
      values.push(
        (closer === "]" ? inner : inner.replaceAll(closer + closer, closer)).toLowerCase(),
      );
      index = at;
    } else if (/[A-Za-z_]/.test(char)) {
      let at = index + 1;
      while (at < sql.length && /[A-Za-z0-9_$]/.test(sql[at]!)) at++;
      const word = sql.slice(index, at).toLowerCase();
      words.push(word);
      values.push(word);
      if (words.length <= 3 && word === "trigger" && words[0] === "create") inTrigger = true;
      else if (inTrigger && !inBody && word === "begin") inBody = true;
      // A trigger closes at the END following a body statement’s semicolon.
      else if (afterBodySemicolon && word === "end") inBody = false;
      afterBodySemicolon = false;
      index = at;
    } else {
      if (char === ";") {
        if (inBody) afterBodySemicolon = true;
        else end(index);
      } else if (!/\s/.test(char)) {
        afterBodySemicolon = false;
        // Kept among the values only, so a schema prefix and an argument stay distinct.
        if (char === "." || char === "(") values.push(char);
      }
      index++;
    }
  }
  end(sql.length);
  return found;
}

/** Why the runner refuses `sql` before running it, or undefined when it may run. */
export function refusal(sql: string): string | undefined {
  for (const statement of statements(sql)) {
    const [first] = statement.words;
    // PRAGMA [schema .] name [= value | (argument)]: the name is what decides, never the argument.
    const [, named, dot, afterDot] = statement.values;
    const pragma = dot === "." ? afterDot : named;
    if (first !== undefined && transactionWords.has(first))
      return `A migration may not ${first.toUpperCase()} a transaction: the platform runs each file in one of its own. Remove the statement "${statement.text.slice(0, 60)}".`;
    if (first === "pragma" && pragma === "defer_foreign_keys")
      return "A migration may not set PRAGMA defer_foreign_keys: the runner sets it around each file and checks foreign keys itself.";
    const bytes = new TextEncoder().encode(statement.text).byteLength;
    if (bytes > statementBytes)
      return `A statement in a migration is at most ${formatBytes(statementBytes)}; one here is ${formatBytes(bytes)}. Split it.`;
  }
  return undefined;
}
