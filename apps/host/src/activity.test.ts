import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import {
  ActorId,
  CommentRequest,
  ConnectionId,
  ListEventsQuery,
  ResolutionRequest,
  Revision,
  TokenId,
  type FactCredential,
  type NamedActor,
} from "@bricole/protocol";
import type { ObjectContext } from "./object/context";
import { comment, resolveComment } from "./object/operations/comments";
import { listEvents } from "./object/operations/event-log";
import { grant, removeGrant } from "./object/operations/grants";
import { recordFact, recordToolCall, type Attribution } from "./object/operations/stored-events";
import type { ActorCaller } from "./object/rpc";
import { migrations } from "./object/storage/migrate";
import { pageSize, renderActivity, type ActivityPage } from "./edge/shell/activity";

// An artifact's activity page (edge/shell/activity.ts) rendering what the real listEvents answers
// each reader, over Bun's SQLite with the artifact's own migrations, as object/events.test.ts runs
// it. It sits here because the edge may not import storage, which lays down the schema. The facts
// are written by the real operations; only the directory's labels are given here. The route, the
// directory and the Worker's answers are checked on the local Worker.

const at = "2026-11-23T12:00:00.000Z";
const digest = `sha256:${"0a".repeat(32)}`;
const actor = (letter: string) => ActorId.parse(`act_${letter.repeat(26)}`);
const owner = actor("a");
const contributor = actor("b");
const viewer = actor("c");
const bot = actor("d");
const newcomer = actor("e");
const tokenId = TokenId.parse(`tok_${"t".repeat(26)}`);
const token = { kind: "token", id: tokenId } as const;
const connection = ConnectionId.parse(`con_${"k".repeat(26)}`);
const live = `/a/art_${"x".repeat(26)}`;

const names = new Map<string, NamedActor>([
  [owner, { id: owner, label: "Sam Rivera", kind: "person" }],
  [contributor, { id: contributor, label: "Priya Shah", kind: "person" }],
  [viewer, { id: viewer, label: "Ines Moreau", kind: "person" }],
  [bot, { id: bot, label: "Release bot", kind: "agent" }],
  [newcomer, { id: newcomer, label: "Theo Lindqvist", kind: "person" }],
]);

let db: Database;
let context: ObjectContext;

/** Bun's SQLite behind the slice of SqlStorage the operations call. */
function sqlOf(database: Database) {
  return {
    exec(query: string, ...bindings: (string | number | null)[]) {
      const rows = database.query(query).all(...bindings) as Record<string, SqlStorageValue>[];
      const { n } = database.query("SELECT changes() AS n").get() as { n: number };
      let next = 0;
      return {
        rowsWritten: /^\s*(INSERT|UPDATE|DELETE)/i.test(query) ? n : 0,
        toArray: () => rows,
        next: () =>
          next < rows.length
            ? { done: false, value: rows[next++] }
            : { done: true, value: undefined },
        one: () => {
          if (rows.length !== 1) throw new Error(`expected one row, got ${rows.length}`);
          return rows[0];
        },
      };
    },
  };
}

beforeEach(() => {
  db = new Database(":memory:");
  db.run("PRAGMA foreign_keys = ON");
  for (const statements of migrations) db.run(statements);
  db.run(
    "INSERT INTO revisions (revision, title, author, manifest, manifest_digest, created_at) VALUES (1, 'Q1 launch checklist', ?, '{\"entry\":\"index.html\"}', ?, ?)",
    [owner, digest, at],
  );
  db.run(
    "INSERT INTO artifact (singleton, id, head, created_by, create_digest, created_at) VALUES (1, ?, 1, ?, ?, ?)",
    [`art_${"x".repeat(26)}`, owner, digest, at],
  );
  let seq = 0;
  for (const [who, role] of [
    [owner, "owner"],
    [contributor, "contributor"],
    [viewer, "viewer"],
    [bot, "editor"],
  ] as const) {
    db.run("INSERT INTO grants (actor, role, granted_by, granted_at) VALUES (?, ?, ?, ?)", [
      who,
      role,
      owner,
      at,
    ]);
    db.run(
      "INSERT INTO catalog_updates (seq, actor, role, since, changed_by, recorded_at) VALUES (?, ?, ?, ?, ?, ?)",
      [++seq, who, role, at, owner, at],
    );
  }
  context = {
    state: { getWebSockets: () => [] },
    storage: { sql: sqlOf(db), transactionSync: <T>(run: () => T): T => db.transaction(run)() },
    directory: {
      actor: async (id: ActorId) => ({ id, label: "Fictional", canCreate: false }),
      removeMembership: async () => undefined,
      hideDeletedArtifact: async () => undefined,
    },
    notify: async () => undefined,
    wake: async () => undefined,
  } as unknown as ObjectContext;
});

afterEach(() => setSystemTime());

/** Facts are stamped now, so the story moves the clock to put them on two UTC days. */
const clock = (iso: string) => setSystemTime(new Date(iso));

const as = (who: ActorId, attested: FactCredential = token): ActorCaller => ({
  actor: who,
  credential: { kind: "service-token" },
  attested,
});

let keys = 0;
const key = () => `key-${String(++keys).padStart(16, "0")}`;

const record = (by: Attribution, fact: Parameters<typeof recordFact>[2]) =>
  context.storage.transactionSync(() => recordFact(context.storage.sql, by, fact));

const call = (by: Attribution, tool: string, outcome: "ok" | "tool-error" | "unavailable") =>
  recordToolCall(context.storage, by, tool, Revision.parse(1), async () => {
    if (outcome === "unavailable") throw new Error("the runtime is away");
    return [undefined, outcome] as const;
  }).catch(() => undefined);

/** One of everything, by the real writers, over two UTC days. */
async function story() {
  const revision = Revision.parse(1);
  const session: FactCredential = { kind: "session" };
  clock("2026-11-26T09:14:00.000Z");
  record({ actor: owner, credential: session }, { type: "revision.published", refs: { revision } });
  await grant(context, as(owner, session), { target: newcomer, role: "editor" });
  const posted = await comment(context, as(contributor, session), {
    request: CommentRequest.parse({
      revision: 1,
      target: {},
      body: "Pack lunch.",
      requestKey: key(),
    }),
  });
  if (!posted.ok) throw new Error("post refused");
  await comment(
    context,
    { ...as(bot, { kind: "connection", id: connection }), via: connection },
    {
      request: CommentRequest.parse({
        revision: 1,
        inReplyTo: posted.value.id,
        body: "Done.",
        requestKey: key(),
      }),
    },
  );
  await call({ actor: bot, credential: token }, "import_tasks", "ok");
  clock("2026-11-26T23:59:00.000Z");
  await call({ actor: bot, credential: token }, "assign_owner", "tool-error");
  clock("2026-11-27T08:05:00.000Z");
  await call({ actor: bot, credential: token }, "sync_calendar", "unavailable");
  record(
    { actor: bot, credential: { kind: "publish-credential", source: token } },
    { type: "revision.published", refs: { revision } },
  );
  record({ actor: bot, credential: token }, { type: "website.released", refs: { revision } });
  record(
    { actor: owner, credential: session },
    { type: "revision.rolled-back", refs: { revision, rollbackOf: revision } },
  );
  await resolveComment(context, as(contributor, session), {
    comment: posted.value.id,
    request: ResolutionRequest.parse({ resolved: true, expected: 0, requestKey: key() }),
  });
  await removeGrant(context, as(owner, session), { target: newcomer });
  record({ actor: owner, credential: session }, { type: "website.offline", refs: {} });
  await call({ actor: bot, credential: token }, "import_tasks", "ok");
  // A call whose finish never came, as after the object failed mid-call.
  record(
    { actor: bot, credential: token },
    { type: "tool.called", refs: { tool: "sync_calendar", revision } },
  );
}

async function pageFor(who: ActorId, after = 0): Promise<ActivityPage> {
  const listed = await listEvents(context, as(who), {
    query: ListEventsQuery.parse({ after, limit: pageSize }),
  });
  if (!listed.ok) throw new Error(`list refused: ${JSON.stringify(listed.error)}`);
  return { after, next: listed.value.next, events: listed.value.events, names };
}

const html = async (who: ActorId, after = 0) =>
  renderActivity({
    actorLabel: names.get(who)?.label ?? "",
    reader: who,
    live,
    title: "Q1 launch checklist",
    page: await pageFor(who, after),
  });

/** Each row's sentence and credential line as text, tags stripped. */
const rows = (page: string) =>
  [
    ...page.matchAll(
      /<p class="event-line">(.*?)<\/p><p class="event-how">(.*?)<\/p><\/div>(.*?)<\/li>/g,
    ),
  ].map(([, line = "", how = "", chip = ""]) =>
    [line, how, chip].map((part) => part.replace(/<[^>]+>/g, "").trim()).join(" | "),
  );

test("an owner reads every fact, each tool call as one row with its outcome, and credential IDs", async () => {
  await story();
  const page = await html(owner);
  expect(rows(page)).toEqual([
    "Sam Rivera (you) published revision 1 | in a browser | ",
    "Sam Rivera (you) gave Theo Lindqvist Editor access | in a browser | ",
    "Priya Shah commented on revision 1 | in a browser | ",
    `Release bot Agent replied to a comment | through a connected agent ${connection} | `,
    `Release bot Agent called import_tasks | with token ${tokenId} | Done`,
    "Release bot Agent called assign_owner | with the same token | The tool reported an error",
    // A new day names the credential again.
    `Release bot Agent called sync_calendar | with token ${tokenId} | Execution unconfirmed`,
    // A publish credential is not the token that minted it, so each names the token, as the mock.
    `Release bot Agent published revision 1 | with a publish credential from token ${tokenId} | `,
    `Release bot Agent put revision 1 on the public website | with token ${tokenId} | `,
    "Sam Rivera (you) rolled back to revision 1, saved as revision 1 | in a browser | ",
    "Priya Shah resolved a comment | in a browser | ",
    "Sam Rivera (you) removed Theo Lindqvist’s access | in a browser | ",
    "Sam Rivera (you) took the public website offline | in a browser | ",
    `Release bot Agent called import_tasks | with token ${tokenId} | Done`,
    "Release bot Agent called sync_calendar | with the same token | No outcome recorded",
  ]);
  expect(page).toContain(
    '<h2 id="day-2026-11-26"><time datetime="2026-11-26">Thursday, November 26, 2026</time></h2>',
  );
  expect(page).toContain(
    '<time class="event-time" datetime="2026-11-26T23:59:00.000Z">23:59</time>',
  );
  expect(page.match(/<section class="activity-day"/g)).toHaveLength(2);
  expect(page).toContain('<span class="avatar is-agent" aria-hidden="true">R</span>');
  expect(page).toContain(`<a href="${live}/revisions/1">revision 1</a>`);
  expect(page).toContain('<time datetime="');
  expect(page).toContain("That’s everything so far.");
  expect(page).not.toContain("Later");
  expect(page).not.toContain("Earlier");
  // Nothing of a comment's body reaches the page.
  expect(page).not.toContain("Pack lunch.");
});

test("someone who removes their own access gave it up", async () => {
  // Removing a grant takes an owner's role, so a second owner steps down.
  await grant(context, as(owner), { target: newcomer, role: "owner" });
  await removeGrant(context, as(newcomer, { kind: "session" }), { target: newcomer });
  expect(rows(await html(owner)).at(-1)).toBe(
    "Theo Lindqvist gave up their access | in a browser | ",
  );
});

test("a viewer sees only what listEvents shows it: sharing, but no comments, no tool calls and no IDs", async () => {
  await story();
  const page = await html(viewer);
  expect(rows(page)).toEqual([
    "Sam Rivera published revision 1 | in a browser | ",
    "Sam Rivera gave Theo Lindqvist Editor access | in a browser | ",
    "Release bot Agent published revision 1 | with a publish credential | ",
    "Release bot Agent put revision 1 on the public website | with a token | ",
    "Sam Rivera rolled back to revision 1, saved as revision 1 | in a browser | ",
    "Sam Rivera removed Theo Lindqvist’s access | in a browser | ",
    "Sam Rivera took the public website offline | in a browser | ",
  ]);
  expect(page).not.toContain("tok_");
  expect(page).not.toContain("con_");
  // A contributor reads comments, but no tool call and no credential ID.
  const contributed = rows(await html(contributor));
  expect(contributed.some((line) => line.startsWith("Priya Shah (you) commented"))).toBe(true);
  expect(contributed.some((line) => line.includes("called"))).toBe(false);
  expect(contributed.join("\n")).not.toContain("tok_");
});

test("a full scan pages Later and Earlier; a stretch a viewer cannot see says so; the end says caught up", async () => {
  // 60 comments: two pages for the owner, a hidden stretch for the viewer.
  for (let i = 0; i < 60; i++)
    await comment(context, as(contributor, { kind: "session" }), {
      request: CommentRequest.parse({ revision: 1, target: {}, body: "Note.", requestKey: key() }),
    });
  record(
    { actor: bot, credential: token },
    {
      type: "tool.called",
      refs: { tool: "import_tasks", revision: Revision.parse(1) },
    },
  );
  const first = await html(owner);
  expect(rows(first)).toHaveLength(50);
  expect(first).toContain(`href="${live}/activity?after=50">Later`);
  expect(first).toContain("Oldest first.");
  expect(first).not.toContain("Earlier");
  const second = await html(owner, 50);
  expect(rows(second)).toHaveLength(11);
  expect(second).toContain(`href="${live}/activity">`);
  expect(second).toContain("No outcome recorded");
  expect(second).not.toContain("Later");

  const hidden = await html(viewer);
  expect(hidden).toContain("Nothing here you can see");
  expect(hidden).toContain("Later activity may still follow.");
  expect(hidden).toContain(`href="${live}/activity?after=50">Later`);
  const hiddenEnd = await html(viewer, 50);
  expect(hiddenEnd).toContain("Nothing here you can see");
  expect(hiddenEnd).not.toContain("Later activity may still follow.");
  const caughtUp = await html(owner, 61);
  expect(caughtUp).toContain("No activity after this point yet.");
  expect(caughtUp).toContain(`href="${live}/activity?after=11">`);
});

test("a call whose finish may be on the next page carries no chip", async () => {
  for (let i = 0; i < 49; i++)
    record(
      { actor: owner, credential: { kind: "session" } },
      {
        type: "website.offline",
        refs: {},
      },
    );
  await call({ actor: bot, credential: token }, "import_tasks", "ok");
  const first = await html(owner);
  expect(rows(first).at(-1)).toBe(
    `Release bot Agent called import_tasks | with token ${tokenId} | `,
  );
  // On the next page its finish reads on its own row.
  expect(rows(await html(owner, 50))).toEqual([
    `Release bot Agent’s call to import_tasks finished | with token ${tokenId} | Done`,
  ]);
});

test("an artifact with no facts yet shows the empty state; a deletion fact reads as one", async () => {
  expect(await html(owner)).toContain("No activity yet");
  expect(await html(owner)).toContain(`<a href="${live}/revisions">Revisions</a>.`);
  // A deleted artifact refuses listEvents, so its fact is written here as deletion writes it.
  record({ actor: owner, credential: { kind: "session" } }, { type: "artifact.deleted", refs: {} });
  expect(rows(await html(owner))).toEqual([
    "Sam Rivera (you) deleted the artifact | in a browser | ",
  ]);
});
