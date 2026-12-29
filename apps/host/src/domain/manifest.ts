import {
  Action,
  exceededLimit,
  manifestIssues,
  serverCodeExceeded,
  type Digest,
  type InlineContent,
  type Issue,
  type Manifest,
  type ToolIssue,
  utf8Length,
} from "@bricole/protocol";
import { ceilings, formatBytes, type Limits } from "@bricole/protocol/limits";

/** How many bytes an inline entry decodes to, known before decoding it. */
export function decodedLength(entry: InlineContent[keyof InlineContent]): number {
  if ("utf8" in entry) return utf8Length(entry.utf8);
  const padding = entry.base64.endsWith("==") ? 2 : entry.base64.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((entry.base64.length * 3) / 4) - padding);
}

// The checks of create and publish that need more than the manifest's own shape: what the host
// offers, what the artifact already stores, and the canonical form its digests are taken over.
// Protocol's manifestIssues and exceededLimit judge the manifest alone.

/**
 * Why `value` cannot be written as JSON exactly: a number that is not finite (`1e400` parses as
 * Infinity, which JSON.stringify writes as null, so two requests would share one digest) or text
 * with a lone surrogate, which RFC 8785 refuses. Checked before any digest is taken or stored.
 */
export function jsonIssues(value: unknown, path: string): Issue[] {
  if (typeof value === "number")
    return Number.isFinite(value)
      ? []
      : [{ path, message: "a number JSON can write, not Infinity or NaN" }];
  if (typeof value === "string")
    return value.isWellFormed() ? [] : [{ path, message: "text with no lone surrogate" }];
  if (Array.isArray(value)) return value.flatMap((item, i) => jsonIssues(item, `${path}.${i}`));
  if (typeof value !== "object" || value === null) return [];
  return Object.entries(value).flatMap(([key, member]) => {
    const at = `${path}.${key.toWellFormed()}`;
    return [
      ...(key.isWellFormed() ? [] : [{ path: at, message: "a key with no lone surrogate" }]),
      ...jsonIssues(member, at),
    ];
  });
}

/**
 * RFC 8785's JSON Canonicalization Scheme for the JSON a request carries: object keys sorted by
 * UTF-16 code units, no whitespace, and ECMAScript's own number and string forms, which are the
 * scheme's. An absent (undefined) member is left out, as JSON.stringify leaves it out.
 */
export function canonicalJson(value: unknown): string {
  // A request with either was refused by jsonIssues first, so meeting one here is a bug.
  if (typeof value === "number" && !Number.isFinite(value))
    throw new TypeError("a number that is not finite has no canonical form");
  if (typeof value === "string" && !value.isWellFormed())
    throw new TypeError("text with a lone surrogate has no canonical form");
  if (value === null || typeof value !== "object") {
    const text = JSON.stringify(value);
    if (text === undefined) throw new TypeError(`${typeof value} has no JSON form`);
    return text;
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const members = Object.entries(value)
    .filter(([, member]) => member !== undefined)
    // Code-unit order, which `<` on strings is; localeCompare would not be.
    .toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, member]) => `${canonicalJson(key)}:${canonicalJson(member)}`);
  return `{${members.join(",")}}`;
}

/**
 * The provisional refusal of `files`: this host
 * does not offer the binding until FILES is built, so a create or publish declaring it stops at
 * step 3, before anything is provisioned or run.
 */
export const filesRefusal: Issue = {
  path: "manifest.bindings",
  message:
    "This host does not offer the files binding yet. Remove it from bindings; keep the app's own files in its database or its bundle.",
};

/** Issues as one sentence, `path: message` each, ending in a single period. */
export function listIssues(issues: readonly Issue[]): string {
  return `${issues.map((issue) => `${issue.path}: ${issue.message.replace(/\.$/, "")}`).join("; ")}.`;
}

export type ManifestVerdict =
  | { readonly ok: true }
  | { readonly ok: false; readonly error: "invalid-request"; readonly issues: readonly Issue[] }
  | { readonly ok: false; readonly error: "too-large"; readonly message: string };

/** What the limits of step 3 judge a manifest by. */
export type LimitScope = {
  readonly publish: Limits["publish"];
  /**
   * The manifest is identical to a revision the artifact stores: a rollback, which no size limit
   * refuses, since its files were judged when they arrived.
   */
  readonly rollback: boolean;
  /** Whether the artifact already stores a digest, whose bytes therefore do not arrive again. */
  readonly held: (digest: Digest) => boolean;
};

/**
 * Step 3 of publish, and of create: the binding this host does not offer, then the validity table
 * (400), then the limits (413). The first that fails decides. A based manifest declares no
 * bindings at all, so the validity table answers it first, with an issue at each field it may not
 * declare, rather than the files refusal alone.
 */
export function judgeManifest(
  manifest: Manifest,
  purpose: "create" | "publish",
  scope: LimitScope,
): ManifestVerdict {
  if (manifest.base === undefined && (manifest.bindings ?? []).includes("files"))
    return { ok: false, error: "invalid-request", issues: [filesRefusal] };
  const issues = manifestIssues(manifest, purpose);
  if (issues.length > 0) return { ok: false, error: "invalid-request", issues };
  if (scope.rollback) return { ok: true };
  const exceeded =
    exceededLimit(manifest, scope.publish, scope.held) ?? serverCodeExceeded(manifest);
  if (exceeded !== undefined) return { ok: false, error: "too-large", message: exceeded };
  return { ok: true };
}

/**
 * The UTF-8 length of the longest statement in a migration file. A semicolon ends a statement only
 * outside quotes, identifiers in brackets or backticks, comments, and a trigger's BEGIN … END body.
 * The body ends only at an END that stands where a statement could begin, right after BEGIN or a
 * body statement's semicolon, so a column named end (NEW.end) or a CASE's END never ends it.
 * Leading whitespace is not counted.
 */
export function longestStatement(sql: string): number {
  let longest = 0;
  let start = 0;
  let words: string[] = [];
  let begun = false;
  // Whether the next token stands where a body statement could begin.
  let atBoundary = false;
  // Whether the last token was the END that closes the trigger's body.
  let bodyEnded = false;
  const finish = (end: number) => {
    longest = Math.max(longest, utf8Length(sql.slice(start, end).trimStart()));
    start = end;
    words = [];
    begun = false;
    atBoundary = false;
    bodyEnded = false;
  };
  const isTrigger = () => {
    const [create, second, third] = words;
    if (create !== "CREATE") return false;
    return (
      second === "TRIGGER" || ((second === "TEMP" || second === "TEMPORARY") && third === "TRIGGER")
    );
  };
  const close: Readonly<Record<string, string>> = { "'": "'", '"': '"', "`": "`", "[": "]" };
  let i = 0;
  while (i < sql.length) {
    const char = sql[i] ?? "";
    const closing = close[char];
    if (/\s/.test(char)) i++;
    else if (sql.startsWith("--", i)) {
      const end = sql.indexOf("\n", i);
      i = end === -1 ? sql.length : end + 1;
    } else if (sql.startsWith("/*", i)) {
      const end = sql.indexOf("*/", i + 2);
      i = end === -1 ? sql.length : end + 2;
    } else if (closing !== undefined) {
      // A doubled quote inside a string is an escaped quote, so scanning resumes after the pair.
      let j = i + 1;
      for (;;) {
        const at = sql.indexOf(closing, j);
        if (at === -1) {
          j = sql.length;
          break;
        }
        if (closing !== "]" && sql[at + 1] === closing) j = at + 2;
        else {
          j = at + 1;
          break;
        }
      }
      i = j;
      atBoundary = false;
      bodyEnded = false;
    } else if (/[A-Za-z_]/.test(char)) {
      let j = i + 1;
      while (j < sql.length && /[A-Za-z0-9_$]/.test(sql[j] ?? "")) j++;
      const word = sql.slice(i, j).toUpperCase();
      words.push(word);
      bodyEnded = isTrigger() && begun && atBoundary && word === "END";
      if (isTrigger() && !begun && word === "BEGIN") {
        begun = true;
        atBoundary = true;
      } else atBoundary = false;
      i = j;
    } else if (char === ";") {
      i++;
      if (isTrigger() && begun && !bodyEnded) {
        atBoundary = true;
        bodyEnded = false;
      } else finish(i);
    } else {
      i++;
      atBoundary = false;
      bodyEnded = false;
    }
  }
  if (sql.slice(start).trim() !== "") finish(sql.length);
  return longest;
}

const statementBytes = ceilings.doStatementBytes.value;

/** The 413 sentence when a migration file holds a statement over the SQL statement ceiling, else undefined. */
export function statementLimitExceeded(path: string, sql: string): string | undefined {
  const longest = longestStatement(sql);
  return longest > statementBytes
    ? `One SQL statement in a migration is at most ${formatBytes(statementBytes)}; ${path} holds one of ${formatBytes(longest)}. Split it into several statements.`
    : undefined;
}

/** The digests a manifest lists that the store lacks, each once, in the manifest's order. */
export function missingDigests(manifest: Manifest, stored: (digest: Digest) => boolean): Digest[] {
  return [...new Set(manifest.files.map((file) => file.digest))].filter(
    (digest) => !stored(digest),
  );
}

/**
 * Each listed file whose stored bytes are not the size the manifest gives it. The limits are judged
 * on the manifest's sizes, and assets are served with them, so a size must be the bytes' own.
 */
export function sizeIssues(
  manifest: Manifest,
  storedSize: (digest: Digest) => number | undefined,
): Issue[] {
  return manifest.files.flatMap((file, index) => {
    const size = storedSize(file.digest);
    return size === undefined || size === file.size
      ? []
      : [
          {
            path: `manifest.files.${index}.size`,
            message: `${file.path} is ${size} bytes, not ${file.size}`,
          },
        ];
  });
}

/**
 * The sentence when adding `adding` new bytes would pass the artifact's `artifactBytes`, else
 * undefined. Adding nothing passes, however much the artifact holds: a lowered limit refuses only
 * new bytes.
 */
export function artifactLimitExceeded(
  publish: Limits["publish"],
  storedBytes: number,
  adding: number,
): string | undefined {
  return adding > 0 && storedBytes + adding > publish.artifactBytes
    ? `An artifact stores at most ${formatBytes(publish.artifactBytes)} of distinct bytes; it holds ${formatBytes(storedBytes)} and these add ${formatBytes(adding)}.`
    : undefined;
}

/** The sentence when inline content passes `inlineBytes` per request, else undefined. */
export function inlineLimitExceeded(
  publish: Limits["publish"],
  decodedBytes: number,
): string | undefined {
  return decodedBytes > publish.inlineBytes
    ? `Inline content is at most ${formatBytes(publish.inlineBytes)} per request; this one carries ${formatBytes(decodedBytes)}. Upload larger files by digest.`
    : undefined;
}

/** How a refusal of a file sent whole ends: with the way to send it, where this host has one. */
export function largerFiles(publish: Limits["publish"]): string {
  return publish.largeFileBytes > publish.fileBytes
    ? ` in one request. Send a larger file, up to ${formatBytes(publish.largeFileBytes)}, in parts: PUT /api/artifacts/{artifact}/blobs/{digest}/parts, or bricole publish.`
    : ". Larger bytes cannot be stored here.";
}

/** The sentence when one file's arriving bytes pass `fileBytes`, at upload or inline, else undefined. */
export function fileLimitExceeded(publish: Limits["publish"], bytes: number): string | undefined {
  return bytes > publish.fileBytes
    ? `A file is at most ${formatBytes(publish.fileBytes)}; this one is ${formatBytes(bytes)}${largerFiles(publish)}`
    : undefined;
}

/**
 * A rollback's registry is revision k's, copied as stored: today's producer rules do not judge it
 * again, and only an action this host no longer defines refuses it.
 */
export function removedActions(tools: readonly Readonly<Record<string, unknown>>[]): ToolIssue[] {
  return tools.flatMap((tool) => {
    const name = typeof tool["name"] === "string" ? tool["name"] : undefined;
    return Action.safeParse(tool["action"]).success
      ? []
      : [
          {
            ...(name === undefined ? {} : { tool: name }),
            rule: "action",
            message: `Tool ${name ?? "without a name"} names ${String(tool["action"])}, an action this host no longer defines.`,
          },
        ];
  });
}
