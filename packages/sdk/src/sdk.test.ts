import { describe, expect, test } from "bun:test";
import { locate, quoteOf, trimEdges } from "./annotator/measure";
import { afterClose, retryDelay } from "./live";
import { listArtifacts } from "./relay";
import { BricoleError, bricole } from "./server";

// The server entry reads real Requests the way the host forwards them (domain/forward.ts); the
// measures are the string rules a selection and a stored quote share.

const forwarded = (extra: Record<string, string> = {}) =>
  new Request("https://art-x.example.invalid/tasks", {
    headers: {
      "bricole-artifact-id": `art_${"a".repeat(26)}`,
      "bricole-artifact-revision": "4",
      "bricole-artifact-title": encodeURIComponent("Week of Nov 23 · École"),
      ...extra,
    },
  });

const viewerHeaders = {
  "bricole-viewer-id": `act_${"b".repeat(26)}`,
  "bricole-viewer-kind": "person",
  "bricole-viewer-label": encodeURIComponent("Sam Rivera"),
  "bricole-viewer-role": "contributor",
  "bricole-viewer-can": "artifact.read comments.write data.write",
};

describe("bricole() on the server", () => {
  test("reads the artifact and the viewer the host forwarded", () => {
    const { artifact, viewer, live } = bricole(forwarded(viewerHeaders), {});
    expect(artifact as unknown).toEqual({
      id: `art_${"a".repeat(26)}`,
      title: "Week of Nov 23 · École",
      revision: 4,
    });
    expect(viewer).toMatchObject({ label: "Sam Rivera", kind: "person", role: "contributor" });
    expect(viewer?.can("data.write")).toBe(true);
    expect(viewer?.can("data.writeAll")).toBe(false);
    expect(viewer?.can("no.such.action")).toBe(false);
    expect(live).toBeUndefined();
  });

  test("has no viewer when the platform itself calls, and a via for a connected agent", () => {
    expect(bricole(forwarded(), {}).viewer).toBeNull();
    const agent = bricole(
      forwarded({
        ...viewerHeaders,
        "bricole-via-id": `con_${"c".repeat(26)}`,
        "bricole-via-label": encodeURIComponent("Claude Code"),
      }),
      {},
    ).viewer;
    if (agent === null || agent.kind === "anonymous") throw new Error("expected a member");
    expect(agent.via as unknown).toEqual({ id: `con_${"c".repeat(26)}`, label: "Claude Code" });
  });

  test("reads a share link's visitor as an anonymous viewer, with no id or label", () => {
    const { viewer } = bricole(
      forwarded({
        "bricole-viewer-kind": "anonymous",
        "bricole-viewer-role": "viewer",
        "bricole-viewer-can": "artifact.read data.read",
      }),
      {},
    );
    expect(viewer).toMatchObject({ kind: "anonymous", role: "viewer" });
    expect(viewer !== null && "id" in viewer).toBe(false);
    expect(viewer !== null && "label" in viewer).toBe(false);
    expect(viewer?.can("data.read")).toBe(true);
    expect(viewer?.can("people.list")).toBe(false);
    if (viewer === null) return;
    // @ts-expect-error A viewer names someone only once code has ruled out a visitor.
    void viewer.id;
    if (viewer.kind !== "anonymous") void viewer.id;
  });

  test("refuses anonymous headers that also name someone or claim more than the viewer role", () => {
    const anonymous = {
      "bricole-viewer-kind": "anonymous",
      "bricole-viewer-role": "viewer",
      "bricole-viewer-can": "artifact.read data.read",
    };
    for (const extra of [
      { "bricole-viewer-id": `act_${"b".repeat(26)}` },
      { "bricole-viewer-role": "contributor" },
      { "bricole-viewer-role": "" },
    ])
      expect(() => bricole(forwarded({ ...anonymous, ...extra }), {})).toThrow(BricoleError);
  });

  test("publishes through env.LIVE when the revision declares it", async () => {
    const sent: unknown[] = [];
    const LIVE = {
      publish: async (channel: string, event: unknown) => void sent.push([channel, event]),
    };
    await bricole(forwarded(viewerHeaders), { LIVE }).live?.publish("items", { changed: "item-7" });
    expect(sent).toEqual([["items", { changed: "item-7" }]]);
  });

  test("refuses a request that did not come through a host", () => {
    expect(() => bricole(new Request("https://example.invalid/"), {})).toThrow(BricoleError);
  });
});

describe("the annotator's measures", () => {
  test("trims whitespace at the edges only, never widening the person's range", () => {
    const text = "Swim lesson · 3:30 pm ";
    expect(trimEdges(text, 13, 22)).toEqual({ start: 14, end: 21 });
    // Part of an identifier stays part of it.
    expect(trimEdges("task-7f3a2c", 5, 8)).toEqual({ start: 5, end: 8 });
    expect(trimEdges("   ", 0, 3)).toBeUndefined();
  });

  test("keeps 32 units of context, never cutting a surrogate pair", () => {
    const text = `xxxxx😀${"x".repeat(31)}ab${"y".repeat(31)}😀`;
    const quote = quoteOf(text, 38, 40);
    expect(quote?.exact).toBe("ab");
    // 32 units on either side would start and end inside an emoji: the context stops short of it.
    expect(quote?.prefix).toBe("x".repeat(31));
    expect(quote?.suffix).toBe("y".repeat(31));
    expect(quoteOf("a😀b", 1, 2)).toBeUndefined();
    expect(quoteOf("z".repeat(2001), 0, 2001)).toBeUndefined();
  });

  test("re-anchors by offsets, then context, then a unique quote", () => {
    const quote = { exact: "ordered", prefix: "Lunch: ", suffix: ".", start: 7, end: 14 };
    expect(locate("Lunch: ordered.", quote)).toEqual({ start: 7, end: 14 });
    // Moved: the offsets no longer hold, the context finds it.
    expect(locate("Friday. Lunch: ordered.", quote)).toEqual({ start: 15, end: 22 });
    // Two identical lines without the context: no guess.
    expect(
      locate("ordered; ordered", { ...quote, prefix: "x", start: 99, end: 106 }),
    ).toBeUndefined();
    expect(locate("now ordered", { ...quote, prefix: "x" })).toEqual({ start: 4, end: 11 });
    expect(locate("Pack lunch.", quote)).toBeUndefined();
  });
});

describe("the event stream's close rule", () => {
  test("stops on 4401, 4403 and 4410 and reconnects on anything else", () => {
    expect([4401, 4403, 4410].map(afterClose)).toEqual(["stop", "stop", "stop"]);
    expect([1006, 1001, 1011].map(afterClose)).toEqual(["reconnect", "reconnect", "reconnect"]);
  });

  test("backs off from 1 s, doubling to 60 s, with jitter", () => {
    expect(retryDelay(0, 1)).toBe(1000);
    expect(retryDelay(0, 0)).toBe(500);
    expect(retryDelay(3, 1)).toBe(8000);
    expect(retryDelay(10, 1)).toBe(60_000);
    expect(retryDelay(10, 0)).toBe(30_000);
  });
});

test("artifacts.list() refuses filters that are not a list of strings before it asks the shell", async () => {
  for (const property of ["team", [1], null])
    await expect(listArtifacts({ property: property as never })).rejects.toMatchObject({
      code: "invalid-request",
    });
  // A list of strings goes on to the shell, which, outside a frame, there is none of.
  await expect(listArtifacts({ property: ["team"] })).rejects.toMatchObject({
    code: "disconnected",
  });
});
