import { afterAll, expect, spyOn, test } from "bun:test";
import { ActorId, type NamedActor } from "@bricole/protocol";
import { activity, renderActivity } from "./activity";

// What a page shows without the event log behind it. The facts every reader sees, from the real
// listEvents, are rendered in src/activity.test.ts, which may lay down the artifact's schema.

const owner = ActorId.parse(`act_${"a".repeat(26)}`);
const stranger = ActorId.parse(`act_${"z".repeat(26)}`);
const live = `/a/art_${"x".repeat(26)}`;
const names = new Map<string, NamedActor>([
  [owner, { id: owner, label: "Sam Rivera", kind: "person" }],
]);

const rows = (page: string) =>
  [
    ...page.matchAll(
      /<p class="event-line">(.*?)<\/p><p class="event-how">(.*?)<\/p><\/div>(.*?)<\/li>/g,
    ),
  ].map(([, line = "", how = "", chip = ""]) =>
    [line, how, chip].map((part) => part.replace(/<[^>]+>/g, "").trim()).join(" | "),
  );

test("a fact, credential or outcome this page does not know falls back to generic words", () => {
  const page = renderActivity({
    actorLabel: "Sam Rivera",
    reader: owner,
    live,
    title: "Q1 launch checklist",
    page: {
      after: 0,
      next: 5,
      names,
      events: [
        {
          seq: 1,
          at: "2026-11-27T17:30:00.000Z",
          type: "artifact.archived",
          actor: owner,
          credential: { kind: "passkey" },
          refs: { reason: "<b>" },
        },
        {
          seq: 2,
          at: "2026-11-27T17:31:00.000Z",
          type: "tool.called",
          actor: stranger,
          credential: { kind: "unknown" },
          refs: { tool: "import_tasks", revision: 1 },
        },
        {
          seq: 3,
          at: "2026-11-27T17:32:00.000Z",
          type: "tool.finished",
          actor: stranger,
          credential: { kind: "unknown" },
          refs: { call: 2, tool: "import_tasks", outcome: "cancelled" },
        },
        {
          seq: 4,
          at: "2026-11-27T17:33:00.000Z",
          type: "tool.called",
          actor: owner,
          credential: { kind: "session" },
          refs: { tool: "import_tasks", revision: 1 },
        },
        {
          seq: 5,
          at: "2026-11-27T17:34:00.000Z",
          type: "tool.finished",
          actor: owner,
          credential: { kind: "session" },
          refs: { call: 4, tool: "import_tasks", outcome: "constructor" },
        },
      ],
    },
  });
  expect(rows(page)).toEqual([
    "Sam Rivera (you) recorded artifact.archived, a kind of activity this page doesn’t describe yet | passkey | ",
    // An actor the directory did not name shows as its ID.
    `${stranger} called import_tasks | credential not recorded | cancelled`,
    // An outcome named like an inherited property is still an outcome this page doesn't know.
    "Sam Rivera (you) called import_tasks | in a browser | constructor",
  ]);
  expect(page).not.toContain("<b>");
  expect(page).toContain(
    '<h2 id="day-2026-11-27"><time datetime="2026-11-27">Friday, November 27, 2026</time></h2>',
  );
});

test("the share link's five facts read as sentences", () => {
  const types = [
    "link.enabled",
    "link.password.set",
    "link.reset",
    "link.password.cleared",
    "link.disabled",
  ];
  const page = renderActivity({
    actorLabel: "Sam Rivera",
    reader: owner,
    live,
    title: "Garden chores",
    page: {
      after: 0,
      next: types.length,
      names,
      events: types.map((type, index) => ({
        seq: index + 1,
        at: `2026-11-27T17:3${index}:00.000Z`,
        type,
        actor: owner,
        credential: { kind: "session" },
        refs: {},
      })),
    },
  });
  expect(rows(page)).toEqual([
    "Sam Rivera (you) let anyone with the link view it | in a browser | ",
    "Sam Rivera (you) set a password on the share link | in a browser | ",
    "Sam Rivera (you) replaced the share link, so the old one stopped working | in a browser | ",
    "Sam Rivera (you) removed the share link’s password | in a browser | ",
    "Sam Rivera (you) turned off the share link | in a browser | ",
  ]);
});

test("activity that could not load says so, under the page head and its switch", () => {
  const page = renderActivity({ actorLabel: "Sam Rivera", reader: owner, live, title: "Q1" });
  expect(page).toContain('<div class="callout is-error" role="alert">');
  expect(page).toContain("Activity couldn’t load. Reload the page in a moment.");
  expect(page).toContain(
    `<nav class="segmented" aria-label="History"><a href="${live}/revisions">Revisions</a><a href="${live}/activity" aria-current="page">Activity</a></nav>`,
  );
});

const logged = spyOn(console, "error").mockImplementation(() => {});
afterAll(() => logged.mockRestore());

test("a session lookup that fails answers the 503 alert; no credential at all goes to sign in", async () => {
  // The directory is the only binding authenticate reaches; here it is down.
  const down = {
    DIRECTORY: {
      idFromName: () => ({}),
      get: () => ({
        actorForToken: async () => {
          throw new Error("the directory is away");
        },
      }),
    },
  } as unknown as Env;
  const url = `https://host.example.test${live}/activity?after=50`;
  const failed = await activity.request(
    url,
    { headers: { Authorization: `Bearer pat_${"a".repeat(43)}` } },
    down,
  );
  expect(failed.status).toBe(503);
  expect(failed.headers.get("Content-Security-Policy")).toBe("frame-ancestors 'none'");
  expect(await failed.text()).toContain("Activity couldn’t load. Reload the page in a moment.");
  expect(logged).toHaveBeenCalledWith("activity page failed", { reason: "rpc" });
  const signedOut = await activity.request(url, {}, down);
  expect(signedOut.status).toBe(303);
  expect(signedOut.headers.get("Location")).toBe(
    `/auth/sign-in?next=${encodeURIComponent(`${live}/activity?after=50`)}`,
  );
});
