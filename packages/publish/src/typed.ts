// How Bricole's three CLIs print a value the reader typed: masked when it may be a secret, quoted
// for a shell when it is repeated in a Try line, and corrected to the nearest known name. Written
// here once and copied verbatim to bricole-operator and create-bricole, which import no workspace
// package, so this module imports nothing.

/** Quotes an argument for a shell only when it needs it, so a Try line pastes as printed. */
export function shellQuote(argument: string): string {
  return /^[\w./:=@%+,-]+$/.test(argument) ? argument : `'${argument.replaceAll("'", `'\\''`)}'`;
}

/** The prefix of a Bricole token or minted credential, pat_ or ppc_, in any case. */
export const credentialPrefix = /(?:pat|ppc)_/i;

/** A run shaped like a token's body: 40 or more letters, digits, _ or -, as base64url writes. */
export const tokenRun = /[\w-]{40,}/;

/**
 * A sign-in's access or refresh token, an actor ID, a grant and a secret joined by colons. The
 * actor ID alone is public and stays visible; with two colon-joined parts after it, it is a secret.
 */
export const signInToken = /act_[a-z2-7]{26}:[\w-]+:[\w-]+/i;

/** Whether text carries the prefix of a Bricole token or minted credential, pat_ or ppc_, anywhere. */
export const hasCredentialPrefix = (text: string) => credentialPrefix.test(text);

/** Text with each terminal control replaced by a space, so a typed value cannot drive the terminal. */
export const printable = (text: string) => text.replace(/\p{Cc}/gu, " ");

/**
 * Whether text holds a run shaped like a token: a pat_ or ppc_ prefix, a sign-in token, or 40 or
 * more letters, digits, _ or -.
 */
export const looksLikeToken = (text: string) =>
  hasCredentialPrefix(text) || signInToken.test(text) || tokenRun.test(text);

/**
 * A value the reader typed, as an error may quote it. The value is one argument, spaces included:
 * one holding a run shaped like a token or a minted credential anywhere is never printed back,
 * since it may be a secret passed by mistake, and a URL in it loses its userinfo, query and
 * fragment.
 */
export function shown(value: string): string {
  const bare = withoutTypedUrlSecrets(value);
  // At least the shapes bricole's masking of a host's text hides, so a sentence that quotes a
  // value only through `shown` is one that masking would leave as it is.
  if (looksLikeToken(value) || bare.length > 120) return "(hidden)";
  return printable(bare);
}

/** Text with any URL's userinfo, query and fragment removed, where a password or token may ride. */
export function withoutUrlSecrets(text: string): string {
  return (
    text
      // Userinfo runs to the last @ before the host, since a password may hold an @ of its own.
      .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/?#]*@/gi, "$1")
      .replace(/([a-z][a-z0-9+.-]*:\/\/[^\s?#]*)[?#]\S*/gi, "$1")
  );
}

/**
 * `withoutUrlSecrets` for one typed argument rather than running text: a password may hold a space,
 * so the userinfo runs to the last @ before the host whatever it holds, and a query or fragment
 * runs to the end of the argument.
 */
export function withoutTypedUrlSecrets(value: string): string {
  return value
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^/?#]*@/gi, "$1")
    .replace(/([a-z][a-z0-9+.-]*:\/\/[^?#]*?)[?#][\s\S]*$/i, "$1");
}

/**
 * Why `shown` would not print a value as typed, in words that quote none of it, for a refusal
 * that must say what to change without repeating the value; undefined when it prints as typed.
 */
export function whyMasked(value: string): string | undefined {
  if (withoutTypedUrlSecrets(value) !== value)
    return "reads as a URL with a user, password, query or fragment";
  if (hasCredentialPrefix(value)) return "holds the prefix of a Bricole token";
  if (signInToken.test(value)) return "holds a Bricole sign-in token";
  if (printable(value) !== value) return "holds a control character";
  if (tokenRun.test(value))
    return "holds a run of 40 or more letters, digits, _ or -, as a token does";
  if (value.length > 120) return "is over 120 characters";
  return undefined;
}

/**
 * The option a typed word names: the part before its first `=` when that part is a plain option
 * name, as `--title=x` names `--title`; otherwise the whole word, which an error masks whole and
 * corrects to nothing, since a URL's userinfo or query may run across the `=`.
 */
export function optionName(word: string): string {
  const equals = word.indexOf("=");
  const name = equals === -1 ? word : word.slice(0, equals);
  return /^-{1,2}[\w-]*$/.test(name) ? name : word;
}

/**
 * Stands in a Try line for a value that may be a secret. The printer leaves out a Try line that
 * holds it: a placeholder would paste as a shell redirection, and the value cannot be repeated.
 */
export const hiddenValue = "\u0000hidden\u0000";

/** A typed value for a Try line: shell-quoted, or `hiddenValue` when it may be a secret. */
export const pasted = (value: string) => (shown(value) === value ? shellQuote(value) : hiddenValue);

/** The edit distance between two words. */
export function distance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    let diagonal = row[0] ?? 0;
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const above = row[j] ?? 0;
      row[j] = Math.min(
        above + 1,
        (row[j - 1] ?? 0) + 1,
        diagonal + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
      diagonal = above;
    }
  }
  return row[b.length] ?? 0;
}

/** The candidate a typo most likely meant, when one is close enough to suggest, whatever its case. */
export function nearest(typed: string, candidates: readonly string[]): string | undefined {
  let best: { readonly name: string; readonly distance: number } | undefined;
  for (const name of candidates) {
    const [a, b] = [typed.toLowerCase(), name.toLowerCase()];
    const d = a.length >= 2 && b.startsWith(a) ? 1 : distance(a, b);
    if (
      d <= Math.max(2, Math.ceil(name.length * 0.45)) &&
      (best === undefined || d < best.distance)
    )
      best = { name, distance: d };
  }
  return best?.name;
}

/** An option's name without its leading dashes. */
const bare = (option: string) => option.replace(/^-+/, "");

/**
 * The option a mistyped one most likely meant, compared without their leading dashes as bricole
 * compares its own, since the dashes every option shares would otherwise count toward a match.
 * A word that is no plain option name, as `optionName` leaves a URL, is corrected to nothing.
 */
export function nearestOption(typed: string, options: readonly string[]): string | undefined {
  if (!/^-{0,2}[\w-]+$/.test(typed)) return undefined;
  const meant = nearest(bare(typed), options.map(bare));
  return options.find((option) => bare(option) === meant);
}
