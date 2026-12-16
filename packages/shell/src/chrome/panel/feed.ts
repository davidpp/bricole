import type { Comment, CommentId } from "@bricole/protocol";

// The panel's copy of the change feed. The cursor moves only to the `next` of a page
// it has fully processed: a number one of its own writes returned can be ahead of changes others
// made meanwhile, and listing after it would skip them.

export type CommentFeed = ReturnType<typeof commentFeed>;

export function commentFeed() {
  const comments = new Map<CommentId, Comment>();
  let cursor = 0;
  // Whether a page of the feed has arrived: what the first one holds was there before the reader.
  let received = false;

  /** Keeps the newer copy of each comment: the feed is at least once, and an update is newer. */
  const keep = (changed: readonly Comment[]) => {
    for (const comment of changed) {
      const known = comments.get(comment.id);
      if (known === undefined || comment.changed >= known.changed)
        comments.set(comment.id, comment);
    }
  };

  return {
    comments: comments as ReadonlyMap<CommentId, Comment>,
    get cursor() {
      return cursor;
    },
    /** Whether a page has arrived, so the next one holds only what changed since. */
    get received() {
      return received;
    },
    /** A page of the unfiltered feed after the cursor, processed whole. */
    page(page: { readonly comments: readonly Comment[]; readonly next: number }): void {
      keep(page.comments);
      cursor = Math.max(cursor, page.next);
      received = true;
    },
    /** What this panel's own post or resolve answered: shown at once, the cursor untouched. */
    wrote(comment: Comment): void {
      keep([comment]);
    },
  };
}

/**
 * What the reader hears when a page of the feed brings other people's new comments, or nothing.
 * Only an id the feed has not held counts: the feed redelivers a thread when anyone resolves it,
 * and this panel's own post is already in it. The reader's own comments are never news, even from
 * another tab.
 */
export function arrivals(
  known: ReadonlyMap<CommentId, Comment>,
  page: readonly Comment[],
  actor: string,
): string | undefined {
  const fresh = new Map<CommentId, Comment>();
  for (const comment of page) {
    if (comment.author.id !== actor && !known.has(comment.id)) fresh.set(comment.id, comment);
  }
  const [only, ...rest] = fresh.values();
  if (only === undefined) return undefined;
  if (rest.length > 0) return `${fresh.size} new comments.`;
  return only.inReplyTo === undefined
    ? `New comment from ${only.author.label}.`
    : `${only.author.label} replied.`;
}
