import { Comment, type CommentTarget } from "@bricole/protocol";
import { describe, expect, test } from "bun:test";
import type { View } from "../frame";
import {
  offersRevision,
  pinnedPath,
  placementOf,
  shownOn,
  targetOfAnchor,
  threadsOf,
} from "./threads";

// The panel's grouping: where each thread sits relative to what the frame shows.

let seq = 0;
const comment = (fields: Record<string, unknown>) =>
  Comment.parse({
    id: `cmt_${String.fromCharCode(97 + seq)}${"a".repeat(25)}`,
    seq: ++seq,
    changed: seq,
    author: { id: `act_${"a".repeat(26)}`, label: "Sam Rivera", kind: "person", role: "owner" },
    revision: 1,
    body: "Pack lunch.",
    createdAt: "2026-11-23T12:00:00.000Z",
    ...fields,
  });

const view: View = { path: "/week/2026-11-23", anchors: [] };
const entity: CommentTarget = { part: { entity: "event-swim" }, label: "Swim lesson" };
const quoteHere: CommentTarget = {
  path: "/week/2026-11-23",
  part: { element: "friday" },
  text: { exact: "ordered", prefix: "Lunch: ", suffix: "." },
  label: "Friday",
};

describe("placementOf", () => {
  test("puts a whole-artifact target last, and everything else elsewhere without a view", () => {
    expect(placementOf({}, view, undefined)).toBe("artifact");
    expect(placementOf(quoteHere, undefined, undefined)).toBe("elsewhere");
  });

  test("places a target on this view here, or orphaned once the app could not find it", () => {
    expect(placementOf(quoteHere, view, true)).toBe("here");
    expect(placementOf(quoteHere, view, undefined)).toBe("here");
    expect(placementOf(quoteHere, view, false)).toBe("orphaned");
    expect(placementOf({ path: view.path }, view, false)).toBe("here");
    expect(placementOf({ ...quoteHere, path: "/week/2026-11-30" }, view, true)).toBe("elsewhere");
  });

  test("in an app that reveals, orphans a target only once its reveal could not show it", () => {
    const reveals: View = { ...view, reveals: true };
    // Not found right now, as when the app shows its history: the reveal may still bring it back.
    expect(placementOf(quoteHere, reveals, false)).toBe("here");
    expect(placementOf(quoteHere, reveals, false, true)).toBe("orphaned");
    // Found in the page but not shown when revealed, as in a view the app keeps hidden.
    expect(placementOf(quoteHere, reveals, true, true)).toBe("orphaned");
    expect(placementOf(entity, reveals, true, true)).toBe("orphaned");
  });

  test("places a part with no view here only once the app found it", () => {
    expect(placementOf(entity, view, true)).toBe("here");
    expect(placementOf(entity, view, false)).toBe("elsewhere");
    expect(placementOf(entity, view, undefined)).toBe("elsewhere");
  });
});

describe("a target with words and no view or part", () => {
  const words: CommentTarget = { text: { exact: "Pack lunch", prefix: "", suffix: "." } };

  test("is not about the whole artifact: it is here once found, elsewhere until then", () => {
    expect(placementOf(words, view, true)).toBe("here");
    expect(placementOf(words, view, false)).toBe("elsewhere");
    expect(placementOf(words, undefined, undefined)).toBe("elsewhere");
  });

  test("is sent to the app to anchor", () => {
    const quoted = comment({ target: words, resolution: { state: "open", version: 0 } });
    expect(shownOn(threadsOf([quoted]), view).map((each) => each.id)).toEqual([quoted.id]);
  });
});

describe("threads", () => {
  test("gather replies under their first comment, oldest first", () => {
    const first = comment({ target: {}, resolution: { state: "open", version: 0 } });
    const second = comment({ target: entity, resolution: { state: "open", version: 0 } });
    const reply = comment({ inReplyTo: first.id });
    const threads = threadsOf([reply, second, first]);
    expect(
      threads.map((thread) => [thread.first.id, thread.replies.map((each) => each.id)]),
    ).toEqual([
      [first.id, [reply.id]],
      [second.id, []],
    ]);
  });

  test("ask the app to look only for open threads that can be on this view", () => {
    const here = comment({ target: quoteHere, resolution: { state: "open", version: 0 } });
    const anywhere = comment({ target: entity, resolution: { state: "open", version: 0 } });
    const other = comment({
      target: { ...quoteHere, path: "/week/2026-11-30" },
      resolution: { state: "open", version: 0 },
    });
    const done = comment({ target: quoteHere, resolution: { state: "resolved", version: 9 } });
    const whole = comment({ target: {}, resolution: { state: "open", version: 0 } });
    expect(
      shownOn(threadsOf([here, anywhere, other, done, whole]), view).map((each) => each.id),
    ).toEqual([here.id, anywhere.id]);
  });

  test("target an entity anchor without the view, and a region with it", () => {
    expect(targetOfAnchor(view, { part: { entity: "event-swim" }, label: "Swim" })).toEqual({
      part: { entity: "event-swim" },
      label: "Swim",
    });
    expect(targetOfAnchor(view, { part: { element: "friday" }, label: "Friday" })).toEqual({
      path: view.path,
      part: { element: "friday" },
      label: "Friday",
    });
  });
});

describe("Open revision n", () => {
  test("opens the comment's own page of that revision, or its entry page without one", () => {
    expect(pinnedPath(3, "/guide/install.html")).toBe("/__bricole/revisions/3/guide/install.html");
    expect(pinnedPath(3, "/week/2026-11-23?view=list")).toBe(
      "/__bricole/revisions/3/week/2026-11-23?view=list",
    );
    expect(pinnedPath(3, "/")).toBe("/__bricole/revisions/3/");
    expect(pinnedPath(3, undefined)).toBe("/__bricole/revisions/3/");
  });

  test("resolves dot segments in the comment's path first, so the page stays in that revision", () => {
    expect(pinnedPath(3, "/guide/./install.html")).toBe(
      "/__bricole/revisions/3/guide/install.html",
    );
    for (const path of [
      "/../../../index.html",
      "/guide/%2e%2e/%2e%2e/%2E%2E/index.html",
      "/.%2e/..%2f../index.html",
    ])
      expect(pinnedPath(3, path)).toStartWith("/__bricole/revisions/3/");
    expect(pinnedPath(3, "/../../../index.html")).toBe("/__bricole/revisions/3/index.html");
    expect(pinnedPath(3, "/a/../../4/index.html")).toBe("/__bricole/revisions/3/4/index.html");
  });

  test("is offered for a comment on another revision, and on another page of the one pinned", () => {
    const onGuide = comment({ revision: 3, target: { path: "/guide/install.html" } });
    expect(offersRevision(onGuide, 5, undefined)).toBe(true);
    expect(offersRevision(onGuide, 3, undefined)).toBe(false);
    // Revision 3's entry page is pinned, so 3 is on screen; its guide page is still a page away.
    expect(offersRevision(onGuide, 3, { revision: 3, path: "/__bricole/revisions/3/" })).toBe(true);
    expect(offersRevision(onGuide, 2, { revision: 2, path: "/__bricole/revisions/2/" })).toBe(true);
  });
});
