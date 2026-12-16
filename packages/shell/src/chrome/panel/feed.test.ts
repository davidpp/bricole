import { Comment, CommentId } from "@bricole/protocol";
import { describe, expect, test } from "bun:test";
import { arrivals, commentFeed } from "./feed";

// The panel's copy of the comments change feed: its cursor is the `next` of the last page it fully
// processed, never a number its own writes returned.

const at = (letter: string, changed: number, fields: Record<string, unknown> = {}) =>
  Comment.parse({
    id: `cmt_${letter.repeat(26)}`,
    seq: changed,
    changed,
    author: { id: `act_${"a".repeat(26)}`, label: "Sam Rivera", kind: "person", role: "owner" },
    revision: 1,
    body: "Pack lunch.",
    createdAt: "2026-11-23T12:00:00.000Z",
    target: {},
    resolution: { state: "open", version: 0 },
    ...fields,
  });

test("a write the panel made shows at once but does not move the cursor past others' changes", () => {
  const feed = commentFeed();
  feed.page({ comments: [at("a", 5)], next: 5 });
  // Someone else's reply lands at 6 while this panel's own resolve answers at 7.
  feed.wrote(at("b", 7));
  expect(feed.cursor).toBe(5);
  expect(feed.comments.has(CommentId.parse(`cmt_${"b".repeat(26)}`))).toBe(true);
  feed.page({ comments: [at("c", 6), at("b", 7)], next: 7 });
  expect(feed.cursor).toBe(7);
  expect(feed.comments.size).toBe(3);
});

test("an id seen again at a newer number replaces the older copy, and never the other way", () => {
  const feed = commentFeed();
  feed.wrote(at("a", 9, { resolution: { state: "resolved", version: 9 } }));
  feed.page({ comments: [at("a", 4)], next: 4 });
  expect(feed.comments.get(CommentId.parse(`cmt_${"a".repeat(26)}`))?.changed).toBe(9);
  expect(feed.cursor).toBe(4);
});

describe("what the panel announces when the feed brings comments", () => {
  const me = `act_${"a".repeat(26)}`;
  const ines = {
    id: `act_${"c".repeat(26)}`,
    label: "Ines Moreau",
    kind: "person",
    role: "editor",
  };
  const first = CommentId.parse(`cmt_${"a".repeat(26)}`);

  test("another person's new thread or reply is named", () => {
    expect(arrivals(new Map(), [at("b", 2, { author: ines })], me)).toBe(
      "New comment from Ines Moreau.",
    );
    expect(arrivals(new Map(), [at("b", 2, { author: ines, inReplyTo: first })], me)).toBe(
      "Ines Moreau replied.",
    );
  });

  test("several arrivals are counted, never listed", () => {
    const page = [at("b", 2, { author: ines }), at("c", 3, { author: ines, inReplyTo: first })];
    expect(arrivals(new Map(), page, me)).toBe("2 new comments.");
  });

  test("the reader's own comments are silent, from this tab or another", () => {
    expect(arrivals(new Map(), [at("b", 2)], me)).toBeUndefined();
  });

  test("only a feed that has received a page has news; a failed read between pages keeps it", () => {
    const feed = commentFeed();
    feed.wrote(at("a", 1));
    expect(feed.received).toBe(false);
    feed.page({ comments: [at("a", 1)], next: 1 });
    expect(feed.received).toBe(true);
    // A failed read leaves the feed and its cursor as they were, so the retry's page is still news.
    const retried = [at("b", 2, { author: ines })];
    expect(feed.received && arrivals(feed.comments, retried, me)).toBe(
      "New comment from Ines Moreau.",
    );
    expect(commentFeed().received).toBe(false);
  });

  test("a thread the feed already holds is silent when it comes back resolved", () => {
    const feed = commentFeed();
    feed.page({ comments: [at("b", 2, { author: ines })], next: 2 });
    const resolved = at("b", 5, { author: ines, resolution: { state: "resolved", version: 5 } });
    expect(arrivals(feed.comments, [resolved], me)).toBeUndefined();
  });
});
