// The guard on a linked folder's publish: the link records the revision this folder
// last published, and a newer head means someone else published since. Publishing then would
// replace their revision unseen, so bricole stops, says who published it and when, and names the
// flag that publishes over it once the author has looked. Pure, so its sentences are tested as
// they print.
import type { ArtifactRevision, Revision } from "@bricole/protocol";
import { redacted } from "./errors";

/** Control characters written as escapes, so a tab or newline in host text cannot break a line. */
export function oneLine(text: string): string {
  return text.replace(/\p{Cc}/gu, (char) =>
    char === "\n"
      ? "\\n"
      : char === "\t"
        ? "\\t"
        : char === "\r"
          ? "\\r"
          : `\\u${char.codePointAt(0)?.toString(16).padStart(4, "0")}`,
  );
}

/**
 * What to publish over, or why not to. `held` is the revision the publish may replace: the
 * --replace value, else the link's revision, else (an older link, or --artifact) the head itself.
 */
export function decide(
  head: Revision,
  held: Revision | undefined,
): { readonly ok: true } | { readonly ok: false; readonly reason: "newer" | "ahead" } {
  if (held === undefined || held === head) return { ok: true };
  return { ok: false, reason: head > held ? "newer" : "ahead" };
}

const units: readonly (readonly [Intl.RelativeTimeFormatUnit, number])[] = [
  ["minute", 60],
  ["hour", 60 * 60],
  ["day", 24 * 60 * 60],
];

/** When a revision was published, as a person says it: "4 minutes ago", "yesterday", "on Dec 2, 2026". */
export function ago(at: string, now: number): string {
  const seconds = Math.max(0, Math.round((now - Date.parse(at)) / 1000));
  if (seconds < 60) return "a moment ago";
  if (seconds >= 30 * 24 * 60 * 60)
    return `on ${new Date(at).toLocaleDateString("en-US", { dateStyle: "medium" })}`;
  const format = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
  const [unit, size] = units.findLast(([, length]) => seconds >= length) ?? ["minute", 60];
  return format.format(-Math.floor(seconds / size), unit);
}

/**
 * A label or address the host wrote, as a sentence quotes it: on one line, since a newline in it
 * would forge a Try line, and masked, since a person or a connection may be named anything.
 */
const hostText = (text: string) => redacted(oneLine(text));

/** Who published a revision, and through which agent connection when one published for them. */
export const publisher = (revision: Pick<ArtifactRevision, "author" | "via">) =>
  revision.via === undefined
    ? hostText(revision.author.label)
    : `${hostText(revision.author.label)} through ${hostText(revision.via.label)}`;

/**
 * The sentence for a head newer than the revision this publish may replace. `since` says where
 * that revision came from; `override` is the command that publishes over the head, and `page`
 * where to read it. `mine` when the caller published the head, from another folder or a rollback.
 */
export function newerSentence(
  head: Pick<ArtifactRevision, "revision" | "author" | "via" | "createdAt">,
  held: Revision,
  since: "link" | "replace" | "read" | "created",
  override: string,
  now: number,
  page: string,
  mine = false,
): string {
  const after =
    since === "link"
      ? `after this folder's last publish (revision ${held})`
      : since === "replace"
        ? `after revision ${held}, which --replace named`
        : since === "created"
          ? `after revision ${held}, which this publish created`
          : `after this publish read revision ${held}`;
  const by = mine
    ? `you${head.via === undefined ? "" : ` through ${hostText(head.via.label)}`}`
    : publisher(head);
  return `Revision ${head.revision} was published ${ago(head.createdAt, now)} by ${by}, ${after}, so nothing was replaced. Revision ${head.revision} is at ${hostText(page)}; to publish over it anyway, run ${override}.`;
}
