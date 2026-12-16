import type { Comment, CommentId, CommentTarget, Part, Role } from "@bricole/protocol";
import type { View } from "../frame";

// Threads and where each sits relative to what the frame shows: comments on the
// current view first, with ones the app could not find marked "no longer on the page" (for an app
// that reveals, once it could not show them when asked); then ones
// elsewhere in the artifact; then ones on the whole artifact. Without the SDK in the app there is
// no view, and every comment is listed from its snapshot alone.

export type Thread = { readonly first: Comment; readonly replies: readonly Comment[] };

const bySeq = (a: Comment, b: Comment) => a.seq - b.seq;

/** Every thread from a set of comments, oldest first, each with its replies oldest first. */
export function threadsOf(comments: Iterable<Comment>): Thread[] {
  const firsts: Comment[] = [];
  const replies = new Map<CommentId, Comment[]>();
  for (const comment of comments) {
    if (comment.inReplyTo === undefined) firsts.push(comment);
    else replies.set(comment.inReplyTo, [...(replies.get(comment.inReplyTo) ?? []), comment]);
  }
  return firsts
    .toSorted(bySeq)
    .map((first) => ({ first, replies: (replies.get(first.id) ?? []).toSorted(bySeq) }));
}

export type Placement = "here" | "orphaned" | "elsewhere" | "artifact";

/** Whether a target names no view, no part and no words: a comment about the whole artifact. */
const isWhole = (target: CommentTarget | undefined) =>
  target === undefined ||
  (target.path === undefined && target.part === undefined && target.text === undefined);

/**
 * Where a thread belongs. `found` is what the app reported for it on the current view; a thread
 * not yet reported counts as not found. An app that reveals (`view.reveals`) can show a view that
 * holds a target it cannot find right now, as when the reader is in its history, so there a thread
 * is orphaned only once a reveal could not show it (`revealFailed`), and until then keeps its way
 * to the page. A failed reveal orphans a thread the app still finds, hidden in a view it keeps.
 */
export function placementOf(
  target: CommentTarget | undefined,
  view: View | undefined,
  found: boolean | undefined,
  revealFailed = false,
): Placement {
  if (target === undefined || isWhole(target)) return "artifact";
  if (view === undefined) return "elsewhere";
  if (target.path !== undefined) {
    if (target.path !== view.path) return "elsewhere";
    if (target.part === undefined && target.text === undefined) return "here";
    return revealFailed || (found === false && view.reveals !== true) ? "orphaned" : "here";
  }
  return revealFailed ? "orphaned" : found === true ? "here" : "elsewhere";
}

/** The open threads the app should look for on this view: its own path, or none named. */
export function shownOn(
  threads: readonly Thread[],
  view: View,
): { readonly id: CommentId; readonly target: CommentTarget }[] {
  return threads.flatMap(({ first }) => {
    const { target } = first;
    if (target === undefined || first.resolution?.state === "resolved" || isWhole(target))
      return [];
    // Without a path, a part or words can be on any view; the app says whether they are here.
    const candidate = target.path === undefined || target.path === view.path;
    return candidate ? [{ id: first.id, target }] : [];
  });
}

/** A target from the panel's own "Comment on…" choice: an entity names no view, as in the app. */
export function targetOfAnchor(view: View, anchor: { part: Part; label: string }): CommentTarget {
  return "entity" in anchor.part
    ? { part: anchor.part, label: anchor.label }
    : { path: view.path, part: anchor.part, label: anchor.label };
}

export const roleName: Record<Role, string> = {
  owner: "Owner",
  editor: "Editor",
  contributor: "Contributor",
  viewer: "Viewer",
};

/** How a comment names its revision, given the newest one this page has heard of. */
export function revisionWording(revision: number, head: number): string {
  return revision >= head ? `Revision ${revision}` : `Revision ${revision}, since revised`;
}

const base = "https://bricole.invalid";

/**
 * Where "Open revision n" sends the frame: the comment's own page as that revision shipped it,
 * or the revision's entry page when the comment names no page. A stored path may
 * hold dot segments, plain or percent-encoded, which the entry resolves after joining: they are
 * resolved here first, against the app's root, so the page can never climb out of revision n.
 */
export function pinnedPath(revision: number, path: string | undefined): string {
  const root = `/__bricole/revisions/${revision}/`;
  if (path === undefined) return root;
  try {
    const own = new URL(path, base);
    const joined = new URL(`${root}${own.pathname.slice(1)}${own.search}`, base);
    if (own.origin === base && joined.origin === base && joined.pathname.startsWith(root))
      return joined.pathname + joined.search;
  } catch {
    // Unparseable: the revision's entry page.
  }
  return root;
}

/** The page of an earlier revision the frame shows read-only, as `pinnedPath` named it. */
export type Pinned = { readonly revision: number; readonly path: string };

/**
 * Whether a comment offers "Open revision n": its revision is not the one on screen, or that
 * revision is pinned, where the comment's own page may be another than the one showing.
 */
export function offersRevision(
  comment: Pick<Comment, "revision">,
  onScreen: number,
  pinned: Pinned | undefined,
): boolean {
  return comment.revision !== onScreen || pinned?.revision === comment.revision;
}
