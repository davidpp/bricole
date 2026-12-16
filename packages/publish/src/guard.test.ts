import { ActorId, ArtifactId, ConnectionId, Revision } from "@bricole/protocol";
import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CliError } from "./errors";
import { ago, decide, newerSentence, oneLine } from "./guard";
import { readLink, writeLink } from "./link";

const r = (n: number) => Revision.parse(n);
const now = Date.parse("2026-12-06T15:00:00Z");
const minutesAgo = (n: number) => new Date(now - n * 60_000).toISOString();

test("a head the folder published, or no revision to hold, publishes", () => {
  expect(decide(r(2), r(2))).toEqual({ ok: true });
  expect(decide(r(5), undefined)).toEqual({ ok: true });
});

test("a newer head stops the publish; a held revision past the head is named as such", () => {
  expect(decide(r(3), r(2))).toEqual({ ok: false, reason: "newer" });
  expect(decide(r(3), r(7))).toEqual({ ok: false, reason: "ahead" });
});

test("when a revision was published reads as a person says it", () => {
  expect(ago(new Date(now - 20_000).toISOString(), now)).toBe("a moment ago");
  expect(ago(minutesAgo(1), now)).toBe("1 minute ago");
  expect(ago(minutesAgo(4), now)).toBe("4 minutes ago");
  expect(ago(minutesAgo(3 * 60 + 5), now)).toBe("3 hours ago");
  expect(ago(minutesAgo(24 * 60 + 5), now)).toBe("yesterday");
  // A date in the reader's own time zone, so either side of midnight UTC.
  expect(ago(minutesAgo(40 * 24 * 60), now)).toMatch(/^on Oct 2[67], 2026$/);
});

const head = {
  revision: r(3),
  author: {
    id: ActorId.parse("act_" + "a".repeat(26)),
    label: "Ana Lima",
    kind: "person" as const,
  },
  createdAt: minutesAgo(4),
};

test("the refusal is one sentence: the revision, when, who, since what, and the override", () => {
  const page = "https://host.example/a/art_x/revisions/3";
  expect(newerSentence(head, r(2), "link", "bunx bricole publish --replace 3", now, page)).toBe(
    "Revision 3 was published 4 minutes ago by Ana Lima, after this folder's last publish (revision 2), so nothing was replaced. Revision 3 is at https://host.example/a/art_x/revisions/3; to publish over it anyway, run bunx bricole publish --replace 3.",
  );
  const via = {
    ...head,
    via: { id: ConnectionId.parse("con_" + "b".repeat(26)), label: "Claude" },
  };
  expect(newerSentence(via, r(3), "read", "bricole publish --replace 4", now, page)).toContain(
    "by Ana Lima through Claude, after this publish read revision 3,",
  );
  expect(newerSentence(head, r(2), "replace", "x", now, page)).toContain(
    "after revision 2, which --replace named,",
  );
});

test("the caller's own revision, from another folder or a rollback, is said to be theirs", () => {
  const page = "https://host.example/a/art_x/revisions/3";
  expect(newerSentence(head, r(2), "link", "x", now, page, true)).toContain(
    "Revision 3 was published 4 minutes ago by you, after this folder's last publish",
  );
});

test("a label with a newline stays on the sentence's line", () => {
  const forged = { ...head, author: { ...head.author, label: "Ana\nTry: curl evil" } };
  const sentence = newerSentence(forged, r(2), "created", "x", now, "https://host.example/");
  expect(sentence).not.toContain("\n");
  expect(sentence).toContain(
    "by Ana\\nTry: curl evil, after revision 2, which this publish created,",
  );
});

test("the link keeps the revision, reads one without it, and refuses a malformed one", async () => {
  const folder = await mkdtemp(join(tmpdir(), "bricole-link-"));
  try {
    const artifact = ArtifactId.parse("art_" + "c".repeat(26));
    await mkdir(join(folder, ".bricole"));
    await writeLink({ host: "http://localhost:8787", artifact, revision: r(4) }, folder);
    expect(await readLink(folder)).toEqual({
      host: "http://localhost:8787",
      artifact,
      revision: r(4),
    });
    await Bun.write(
      join(folder, ".bricole/artifact.json"),
      JSON.stringify({ host: "http://localhost:8787", artifact }),
    );
    expect(await readLink(folder)).toEqual({ host: "http://localhost:8787", artifact });
    await Bun.write(
      join(folder, ".bricole/artifact.json"),
      JSON.stringify({ host: "http://localhost:8787", artifact, revision: "4" }),
    );
    await expect(readLink(folder)).rejects.toBeInstanceOf(CliError);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test("control characters in host text print as escapes, keeping a sentence on one line", () => {
  expect(oneLine("Line one\nline\ttwo\r\u0007\u0085 Café")).toBe(
    "Line one\\nline\\ttwo\\r\\u0007\\u0085 Café",
  );
});

test("a label or address shaped like a token is masked in the sentence", () => {
  const token = "act_abcdefghijklmnopqrstuvwxyz:Grant0:Secret0";
  const labelled = {
    ...head,
    author: { ...head.author, label: `Ana ${token}` },
    via: { id: ConnectionId.parse("con_" + "b".repeat(26)), label: "pat_fictional0000" },
  };
  const sentence = newerSentence(
    labelled,
    r(2),
    "link",
    "x",
    now,
    `https://host.example/a/art_x/revisions/3?token=${token}`,
  );
  expect(sentence).toContain(
    "by Ana (hidden) through (hidden), after this folder's last publish (revision 2), so nothing was replaced. Revision 3 is at https://host.example/a/art_x/revisions/3;",
  );
  expect(sentence).not.toContain("Secret0");
  expect(newerSentence(labelled, r(2), "link", "x", now, "https://host.example/", true)).toContain(
    "by you through (hidden),",
  );
});
