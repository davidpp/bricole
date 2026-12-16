import {
  ActorId,
  ArtifactId,
  ConnectionId,
  Revision,
  type ConnectionListing,
  type Grant,
  type Member,
  type ToolEntry,
} from "@bricole/protocol";
import { afterAll, afterEach, describe, expect, spyOn, test } from "bun:test";
import { listedTools, type ListedTools } from "../../object/operations/stored-tools";
import { encode, type Wire } from "../../object/operations/stored-wire";
import type { ListPeopleResult } from "../../object/operations/people";
import type { ListToolsResult } from "../../object/operations/tools";
import type { ReadResult } from "../../object/operations/read";
import {
  accessGrants,
  accessPeople,
  artifactTitles,
  artifactValues,
  appliedBaseTitle,
  connectTools,
  mcpServer,
  namedArtifactLimit,
} from "./index";
import { renderConnectionsPage } from "./connections";
import { renderHomePage } from "./home";

const id = ArtifactId.parse(`art_${"c".repeat(26)}`);
const server = `https://host.example.test/a/${id}/mcp`;
const readBeds: ToolEntry = {
  name: "read_beds",
  description: "The garden's beds.",
  inputSchema: { type: "object" },
  action: "artifact.read",
};

const logged = spyOn(console, "error").mockImplementation(() => {});
afterEach(() => logged.mockClear());
afterAll(() => logged.mockRestore());

const read = (result: ReadResult) => async () => result;

describe("artifactValues", () => {
  const revision = {} as Extract<ReadResult, { ok: true }>["value"]["revision"];

  test("answers the values the object reads", async () => {
    const values = { tags: ["field notes"] };
    expect(
      await artifactValues(id, read({ ok: true, value: { revision, properties: values } })),
    ).toEqual(values);
  });

  test("a forbidden read refuses the page; a missing head or a failed read drops only the card", async () => {
    expect(
      await artifactValues(id, read({ ok: false, error: { error: "forbidden", role: "viewer" } })),
    ).toBe("refused");
    expect(
      await artifactValues(id, read({ ok: false, error: { error: "not-found" } })),
    ).toBeUndefined();
    expect(
      await artifactValues(id, async () => {
        throw new Error("storage reset");
      }),
    ).toBeUndefined();
    expect(logged.mock.calls).toEqual([
      ["artifact page: properties unavailable", { artifact: id, reason: "rpc" }],
    ]);
  });
});

describe("accessGrants", () => {
  const owner: Grant = { actor: ActorId.parse(`act_${"o".repeat(26)}`), role: "owner" };
  const viewer: Grant = { actor: ActorId.parse(`act_${"v".repeat(26)}`), role: "viewer" };

  test("answers the grants the object lists, in its order", async () => {
    const answer: ListPeopleResult = { ok: true, value: [owner, viewer] };
    expect(await accessGrants(id, async () => answer)).toEqual([owner, viewer]);
    expect(logged).not.toHaveBeenCalled();
  });

  test("a grant removed since discovery refuses the page", async () => {
    const answer: ListPeopleResult = { ok: false, error: { error: "not-found" } };
    expect(await accessGrants(id, async () => answer)).toBe("refused");
    expect(logged).not.toHaveBeenCalled();
  });

  test("a read that throws drops only the card, logged with the artifact and a fixed reason", async () => {
    const grants = await accessGrants(id, async () => {
      throw new Error(`grant for ${owner.actor} unreadable: Durable Object storage reset`);
    });
    expect(grants).toBeUndefined();
    expect(logged.mock.calls).toEqual([
      ["artifact page: people list unavailable", { artifact: id, reason: "rpc" }],
    ]);
  });
});

describe("accessPeople", () => {
  const owner: Member = {
    id: ActorId.parse(`act_${"o".repeat(26)}`),
    label: "Odile Ferrand",
    kind: "person",
    role: "owner",
  };
  const agent: Member = {
    id: ActorId.parse(`act_${"a".repeat(26)}`),
    label: "Garden planner",
    kind: "agent",
    role: "editor",
  };

  test("answers the people the directory names, in their order", async () => {
    expect(await accessPeople(id, async () => [owner, agent])).toEqual([owner, agent]);
    expect(logged).not.toHaveBeenCalled();
  });

  test("a grantee the directory cannot name drops only the card, logged without the actor", async () => {
    const missing = ActorId.parse(`act_${"m".repeat(26)}`);
    const people = await accessPeople(id, async () => {
      throw new Error(`actor ${missing} holds a grant but is not in the directory`);
    });
    expect(people).toBeUndefined();
    expect(logged.mock.calls).toEqual([
      ["artifact page: people names unavailable", { artifact: id, reason: "directory" }],
    ]);
  });
});

describe("connectTools", () => {
  test("lists the tools the object answers, under the server URL", async () => {
    const value = encode(listedTools, { tools: [readBeds], revision: Revision.parse(4) });
    expect(await connectTools(id, server, async () => ({ ok: true, value }))).toEqual({
      server,
      tools: [readBeds],
      revision: 4,
    });
    expect(logged).not.toHaveBeenCalled();
  });

  test("a grant removed since discovery refuses the page", async () => {
    const answer: ListToolsResult = { ok: false, error: { error: "not-found" } };
    expect(await connectTools(id, server, async () => answer)).toBe("refused");
  });

  test("a read that throws drops only the card, logged with the artifact and a fixed reason", async () => {
    const tools = await connectTools(id, server, async () => {
      throw new Error("Durable Object reset because its code was updated.");
    });
    expect(tools).toBeUndefined();
    expect(logged.mock.calls).toEqual([
      ["artifact page: tool list unavailable", { artifact: id, reason: "rpc" }],
    ]);
  });

  test("a list that does not decode drops only the card, logged with the artifact and a fixed reason", async () => {
    // A stored tool with no action: the edge's schema refuses what the object sent.
    const { action: _, ...noAction } = readBeds;
    const value = JSON.stringify({ tools: [noAction], revision: 4 }) as Wire<ListedTools>;
    expect(await connectTools(id, server, async () => ({ ok: true, value }))).toBeUndefined();
    expect(logged.mock.calls).toEqual([
      ["artifact page: tool list unavailable", { artifact: id, reason: "decode" }],
    ]);
  });
});

describe("mcpServer", () => {
  test("names the artifact's server on the host's own domain, not the apps domain", () => {
    expect(mcpServer("https:", "apps.example.test", "host.example.test", id)).toBe(
      `https://host.example.test/a/${id}/mcp`,
    );
  });

  test("falls back to the apps domain when the host has no name of its own", () => {
    expect(mcpServer("http:", "localhost:8787", "", id)).toBe(`http://localhost:8787/a/${id}/mcp`);
  });
});

describe("artifactTitles", () => {
  const [rollout, trip, lost] = ["t", "f", "l"].map((letter) =>
    ArtifactId.parse(`art_${letter.repeat(26)}`),
  ) as [ArtifactId, ArtifactId, ArtifactId];
  const actor = ActorId.parse(`act_${"s".repeat(26)}`);

  test("names an artifact the person holds a role in, and marks one they lost", async () => {
    const titles = await artifactTitles([rollout, lost], async (artifact) =>
      artifact === rollout ? "Rollout plan" : undefined,
    );
    expect([...titles]).toEqual([
      [rollout, "Rollout plan"],
      [lost, null],
    ]);
    expect(logged).not.toHaveBeenCalled();
  });

  test("a lookup that throws leaves only its own artifact unnamed, logged without ids or the error", async () => {
    const titles = await artifactTitles([rollout, trip, lost], async (artifact) => {
      if (artifact === trip)
        throw new Error(`consentArtifact(${trip}, ${actor}) failed: storage reset`);
      return artifact === rollout ? "Rollout plan" : undefined;
    });
    expect([...titles]).toEqual([
      [rollout, "Rollout plan"],
      [lost, null],
    ]);
    expect(logged.mock.calls).toEqual([
      ["connections page: artifact names unavailable", { reason: "rpc" }],
    ]);

    // The page still lists every connection with its Disconnect, and says nothing false of the
    // artifact whose name failed.
    const origin = "https://host.example.test";
    const connection = (suffix: string, artifact: ArtifactId): ConnectionListing => ({
      id: ConnectionId.parse(`con_${suffix.repeat(26)}`),
      clientId: "https://claude.ai/oauth/claude-code-client-metadata",
      clientDomain: "claude.ai",
      clientName: "Claude Code",
      redirectHost: "localhost",
      scopes: ["bricole:read"],
      resource: `${origin}/a/${artifact}/mcp`,
      createdAt: "2026-11-20T09:00:00.000Z",
      lastUsedAt: null,
      revokedAt: null,
      revokedBy: null,
    });
    const html = renderConnectionsPage({
      actorLabel: "Sam Rivera",
      origin,
      csrf: "csrf-token",
      connections: [connection("a", rollout), connection("b", trip), connection("c", lost)],
      titles,
      idle: "30 days",
    });
    const rows = html.split('<li class="connection">').slice(1);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toContain("Uses the tools of <strong>Rollout plan</strong>");
    expect(rows[1]).toContain(`Uses the tools of the artifact at <code>/a/${trip}</code>`);
    expect(rows[1]).not.toContain("can no longer open");
    expect(rows[1]).toContain('name="connection" value="con_bbbbbbbbbbbbbbbbbbbbbbbbbb"');
    expect(rows[2]).toContain("Uses the tools of an artifact you can no longer open");
    expect(html).toContain("Disconnect all</button>");
  });

  test(`looks up at most ${namedArtifactLimit} artifacts; the rest are left unnamed`, async () => {
    const many = Array.from({ length: namedArtifactLimit + 5 }, (_, index) =>
      ArtifactId.parse(`art_${"a".repeat(25)}${"abcdefghijklmnopqrstuvwxyz"[index]}`),
    );
    const asked: ArtifactId[] = [];
    const titles = await artifactTitles(many, async (artifact) => {
      asked.push(artifact);
      return "Named";
    });
    expect(asked).toEqual(many.slice(0, namedArtifactLimit));
    expect(titles.size).toBe(namedArtifactLimit);
    expect(titles.has(many[namedArtifactLimit] as ArtifactId)).toBe(false);
    expect(logged).not.toHaveBeenCalled();
  });
});

describe("appliedBaseTitle", () => {
  const base = ArtifactId.parse(`art_${"b".repeat(26)}`);
  const actor = ActorId.parse(`act_${"s".repeat(26)}`);
  const page = (title: string | undefined) =>
    renderHomePage({
      actorLabel: "Sam",
      base,
      baseTitle: title,
      shared: { list: { artifacts: [], nextCursor: null } },
    });

  test("passes on the title the member-only read answers", async () => {
    expect(await appliedBaseTitle(async () => "Weekly plan")).toBe("Weekly plan");
    expect(await appliedBaseTitle(async () => undefined)).toBeUndefined();
    expect(logged).not.toHaveBeenCalled();
  });

  test("a lookup that throws still renders the page, naming the base by its ID", async () => {
    const title = await appliedBaseTitle(async () => {
      throw new Error(`consentArtifact(${base}, ${actor}) failed: storage reset`);
    });
    expect(title).toBeUndefined();
    const html = page(title);
    expect(html).toContain(
      `<span>Based on:</span> <span class="prop-token-value is-id">${base}</span>`,
    );
    expect(logged).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(logged.mock.calls)).not.toContain(base);
    expect(JSON.stringify(logged.mock.calls)).not.toContain(actor);
    expect(JSON.stringify(logged.mock.calls)).not.toContain("storage reset");
  });
});
