import { pageErrorLimits } from "@bricole/protocol/constants";
import type { PageErrorReport } from "@bricole/protocol";

// A page's uncaught errors and unhandled rejections, reported to the artifact's log so whoever
// builds it can read what broke with read_logs. The listeners run from the moment this
// module loads, so a throw before connect() is kept; nothing is sent until the revision the page
// was loaded from is known. Reports go to this page's own origin with the artifact cookie, never
// with a credential, at most `pageErrorLimits.perLoad` per page load.

/** A report before the revision is known. */
type Pending = Omit<PageErrorReport, "revision">;

/** The part of `fetch` the reporter uses. */
export type Send = (body: string) => Promise<{ readonly status: number }>;

export type PageErrors = {
  /** Records an uncaught error, from `window`'s `error` event. */
  error(event: { readonly error?: unknown; readonly message?: string }): void;
  /** Records an unhandled rejection, from `window`'s `unhandledrejection` event. */
  rejection(event: { readonly reason?: unknown }): void;
  /** Sends what was kept, then each report as it comes, for the revision the page was loaded from. */
  start(revision: number): void;
};

/**
 * The reporter of one page load. Identical reports are sent once, and the reporter stops after
 * `perLoad` reports, or once the host answers that this viewer's access ended or that no host
 * is here.
 */
export function pageErrors(send: Send, path: () => string | undefined): PageErrors {
  const kept: Pending[] = [];
  const seen = new Set<string>();
  let revision: number | undefined;
  let stopped = false;

  const deliver = (report: Pending) => {
    // The report's own failure is swallowed: an unhandled rejection here would report itself.
    send(JSON.stringify({ revision, ...report })).then(
      ({ status }) => {
        // Access ended or there is no host here: no later report on this load would be taken.
        if (status === 401 || status === 403 || status === 404) stopped = true;
      },
      () => {},
    );
  };
  const record = (report: Pending) => {
    if (stopped || seen.size >= pageErrorLimits.perLoad) return;
    const key = `${report.kind}\n${report.message}\n${report.stack ?? ""}`;
    if (seen.has(key)) return;
    seen.add(key);
    if (revision === undefined) kept.push(report);
    else deliver(report);
  };
  const at = () => {
    const where = path();
    return where === undefined ? {} : { path: where };
  };

  // A listener never throws into the page, whatever was thrown.
  const listen = (kind: Pending["kind"], thrown: () => unknown) => {
    try {
      const { message, stack } = described(thrown());
      record({ kind, message, ...stack, ...at() });
    } catch {}
  };

  return {
    error: (event) => listen("error", () => event.error ?? event.message),
    rejection: (event) => listen("rejection", () => event.reason),
    start(loaded) {
      if (revision !== undefined) return;
      revision = loaded;
      for (const report of kept.splice(0)) deliver(report);
    },
  };
}

/**
 * Where reports go: this page's own origin, never the document's base URL, which a `<base href>`
 * can point at another site.
 */
export function errorsUrl(origin: string): string {
  return new URL("/__bricole/errors", origin).href;
}

/**
 * What was thrown, as a message and the stack's first lines, cut to the host's limits. Every URL in
 * them loses its query and fragment, where a page keeps codes and tokens.
 */
export function described(thrown: unknown): { message: string; stack?: { stack: string } } {
  if (thrown instanceof Error) {
    const message = cut(
      withoutQueries(`${thrown.name}: ${thrown.message}`),
      pageErrorLimits.messageChars,
    );
    const stack = stackOf(thrown);
    return stack === undefined ? { message } : { message, stack: { stack } };
  }
  return { message: cut(withoutQueries(textOf(thrown)), pageErrorLimits.messageChars) };
}

const urlShape = /\b[a-z][a-z0-9+.-]*:\/\/[^\s()]+/gi;

/**
 * Each URL in `text` without its `?…` or `#…`, keeping a stack frame's `:line:column` after it, as
 * the path the page reports drops them too.
 */
export function withoutQueries(text: string): string {
  return text.replace(urlShape, (url) => {
    const position = /(?::\d+){1,2}$/.exec(url)?.[0] ?? "";
    const address = url.slice(0, url.length - position.length);
    const end = address.search(/[?#]/);
    return (end === -1 ? address : address.slice(0, end)) + position;
  });
}

function stackOf(error: Error): string | undefined {
  if (typeof error.stack !== "string") return undefined;
  const lines = error.stack.split("\n").filter((line) => line.trim() !== "");
  // V8 repeats "Name: message" as the stack's first line; Firefox and Safari do not.
  if (lines[0]?.startsWith(error.name) === true && !/^\s+at /.test(lines[0])) lines.shift();
  const kept = lines
    .slice(0, pageErrorLimits.stackLines)
    .map((line) => withoutQueries(line.trim()));
  return kept.length === 0 ? undefined : cut(kept.join("\n"), pageErrorLimits.stackChars);
}

/**
 * A value that is not an Error: a primitive as its text, anything else only as its kind. An object
 * a page rejects with can hold anything, a person's email or a token among it, so none of its
 * contents is read.
 */
function textOf(thrown: unknown): string {
  if (typeof thrown === "string") return thrown === "" ? "(an empty string)" : thrown;
  if (thrown === null || thrown === undefined) return `(${String(thrown)})`;
  if (typeof thrown === "object" || typeof thrown === "function")
    return `(${Array.isArray(thrown) ? "an array" : kindOf(thrown)})`;
  // A number, boolean, bigint or symbol.
  return String(thrown);
}

function kindOf(value: object): string {
  if (typeof value === "function") return "a function";
  const name: unknown = Object.getPrototypeOf(value)?.constructor?.name;
  return typeof name === "string" && name !== "" && name !== "Object"
    ? `a ${name.slice(0, 64)}`
    : "an object";
}

/** At most `chars` UTF-16 units, never ending in half a surrogate pair. */
function cut(text: string, chars: number): string {
  if (text.length <= chars) return text;
  let end = chars - 1;
  if (/[\uD800-\uDBFF]/.test(text.charAt(end - 1))) end -= 1;
  return `${text.slice(0, end)}…`;
}

/** The page's path when the host would take it as one, without its query or fragment. */
export function pagePath(pathname: string): string | undefined {
  return pathname.startsWith("/") && !pathname.startsWith("//") && pathname.length <= 1024
    ? pathname
    : undefined;
}
