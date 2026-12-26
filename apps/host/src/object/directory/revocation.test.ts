import { Database, type SQLQueryBindings } from "bun:sqlite";
import { beforeEach, describe, expect, test } from "bun:test";
import { day } from "@bricole/protocol/constants";
import { ActorId, ArtifactId, ConnectionId, Revision } from "@bricole/protocol";
import {
  connectedQuery,
  everyConnectionQuery,
  insertConnection,
  listAllConnections,
  listConnections,
  liveConnection,
  liveConnectionQuery,
  recordConnection,
  type NewConnection,
} from "./connections";
import {
  artifactSessionActor,
  liveSession,
  redeemableTicket,
  sessionActor,
  tokenActor,
} from "./credential-read";
import { agentExpiry } from "./migrations/0022-agent-expiry";
import { directory } from "./migrations/0001-directory";
import { connections } from "./migrations/0002-connections";
import { consentDecisions } from "./migrations/0003-consent-decisions";
import { publishCredentials } from "./migrations/0004-publish-credentials";
import { actorDisabled } from "./migrations/0005-actor-disabled";
import { bricoleSessions } from "./migrations/0006-bricole-sessions";
import { publishCredentialSources } from "./migrations/0007-publish-credential-sources";
import { deletedArtifacts } from "./migrations/0008-deleted-artifacts";
import { hostRoles } from "./migrations/0009-host-roles";
import { artifactPreviews } from "./migrations/0010-artifact-previews";
import { listingGrants } from "./migrations/0014-listing-grants";
import { bootstrap } from "./migrations/0015-bootstrap";
import { artifactUpdated } from "./migrations/0016-artifact-updated";
import { artifactBase } from "./migrations/0018-artifact-base";
import { artifactServed } from "./migrations/0019-artifact-served";
import { sessionEmail } from "./migrations/0011-session-email";
import { admission } from "./migrations/0020-admission";
import { linkAccess, listActors, setHostRole, setupClosed } from "./actors";
import { acceptCreate } from "./create-keys";
import { applyResend } from "./listing";
import {
  insertPublishCredential,
  issuePublishCredential,
  livePublishCredential,
  livePublishCredentialQuery,
  type NewPublishCredential,
} from "./publish-credentials";
import {
  actorConnectionQuery,
  disableActor,
  disableCascade,
  enableActor,
  enableStatement,
  revokeConnection,
  revokeConnections,
  revokeConnectionStatement,
  revokeConnectionsStatement,
  type Run,
} from "./revocation";
import type { CredentialSource } from "./rpc";
import { actorForSession, endSession, startSession } from "./sessions";
import { liveProofs } from "./stream-proofs";
import { actorForToken, issueToken, listTokens } from "./tokens";

// Disconnecting and disabling are decided by these statements against the
// directory's rows, so they run on SQLite, the engine a Durable Object runs. The routes, the KV
// cleanup and the refusals they cause are checked on the local Worker.

let db: Database;
const past = "2026-11-23T09:00:00.000Z";
const now = "2026-11-25T10:00:00.000Z";
const later = "2026-11-25T11:00:00.000Z";
const tomorrow = "2026-11-26T10:00:00.000Z";
const avery = ActorId.parse(`act_${"a".repeat(26)}`);
const blake = ActorId.parse(`act_${"b".repeat(26)}`);
const art = "art_aaaaaaaaaaaaaaaaaaaaaaaaaa";
const mcp = "https://pew.example.com/mcp";
const con = (letter: string) => `con_${letter.repeat(26)}`;
const tok = (letter: string) => `tok_${letter.repeat(26)}`;

const run: Run = (query, ...bindings) =>
  db.query(query).all(...(bindings as SQLQueryBindings[])) as ReturnType<Run>;

/** The directory schema immediately before migration 0005. */
function earlierSchema(): void {
  for (const migration of [directory, connections, consentDecisions, publishCredentials])
    db.run(migration);
}

/** One of each credential for `actor`, as the edge would have recorded them. */
function credentials(actor: string, suffix: string): void {
  db.run("INSERT INTO actors (id, label, can_create, created_at) VALUES (?, ?, 1, ?)", [
    actor,
    `${actor}@example.com`,
    past,
  ]);
  db.query(`INSERT INTO connections
    (id, actor, client_id, client_domain, client_name, redirect_host, scopes, resource, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    con(suffix),
    actor,
    "https://claude.ai/oauth/claude-code-client-metadata",
    "claude.ai",
    "Claude Code",
    "localhost",
    "bricole:read bricole:write",
    mcp,
    past,
  );
  db.run("INSERT INTO agent_tokens (id, digest, actor, issued_at) VALUES (?, ?, ?, ?)", [
    tok(suffix),
    `token-${suffix}`,
    actor,
    past,
  ]);
  db.run("INSERT INTO sessions (digest, actor, created_at, expires_at) VALUES (?, ?, ?, ?)", [
    `session-${suffix}`,
    actor,
    past,
    tomorrow,
  ]);
  db.run(
    "INSERT INTO entry_tickets (digest, actor, artifact, session, expires_at) VALUES (?, ?, ?, ?, ?)",
    [`ticket-${suffix}`, actor, art, `session-${suffix}`, tomorrow],
  );
  db.run(
    "INSERT INTO artifact_sessions (digest, actor, artifact, session, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)",
    [`cookie-${suffix}`, actor, art, `session-${suffix}`, past, tomorrow],
  );
}

/** One publish credential minted by each of `actor`'s connection, token and session (0007's shape). */
function mintedCredentials(actor: string, suffix: string): void {
  const sources = [
    ["connection", con(suffix), null, null],
    ["token", null, tok(suffix), null],
    ["session", null, null, `session-${suffix}`],
  ] as const;
  for (const [kind, connection, token, session] of sources)
    db.query(insertPublishCredential).run(
      `by-${kind}-${suffix}`,
      actor,
      art,
      connection,
      token,
      session,
      "bricole:write",
      later,
    );
}

const count = (query: string, ...bindings: SQLQueryBindings[]) =>
  db.query(query).all(...bindings).length;

const ids = (rows: unknown[]) => rows.map((row) => (row as { id: string }).id);

/** How many rows each of `actor`'s sign-in credentials finds: 1 is alive, 0 is refused. */
function signedIn(actor: string, suffix: string) {
  return {
    token: count(tokenActor, `token-${suffix}`, now),
    session: count(sessionActor, `session-${suffix}`, now),
    liveSession: count(liveSession, `session-${suffix}`, actor, now),
    ticket: count(redeemableTicket, `ticket-${suffix}`, art, now, now),
    cookie: count(artifactSessionActor, `cookie-${suffix}`, art, now, now),
    connection: count(liveConnectionQuery, con(suffix), actor, mcp, now),
  };
}

/** `signedIn`, and the publish credentials each source minted. */
function alive(actor: string, suffix: string) {
  return {
    ...signedIn(actor, suffix),
    byConnection: count(livePublishCredentialQuery, `by-connection-${suffix}`, art, now),
    byToken: count(livePublishCredentialQuery, `by-token-${suffix}`, art, now),
    bySession: count(livePublishCredentialQuery, `by-session-${suffix}`, art, now),
  };
}

const allSignedIn = {
  token: 1,
  session: 1,
  liveSession: 1,
  ticket: 1,
  cookie: 1,
  connection: 1,
};
const allAlive = { ...allSignedIn, byConnection: 1, byToken: 1, bySession: 1 };
const allRefused: typeof allAlive = {
  token: 0,
  session: 0,
  liveSession: 0,
  ticket: 0,
  cookie: 0,
  connection: 0,
  byConnection: 0,
  byToken: 0,
  bySession: 0,
};

beforeEach(() => {
  db = new Database(":memory:");
});

test("migration 0005 preserves existing directory rows and leaves every actor enabled", () => {
  earlierSchema();
  credentials(avery, "a");
  const before = db.query("SELECT * FROM actors").all();
  db.run(actorDisabled);
  expect(db.query("SELECT id, label, can_create, created_at FROM actors").all()).toEqual(before);
  expect(db.query("SELECT disabled_at FROM actors").all()).toEqual([{ disabled_at: null }]);
  // Today's reads select host_role and the optional end of each agent credential.
  db.run(hostRoles);
  db.run(agentExpiry);
  expect(signedIn(avery, "a")).toEqual(allSignedIn);
});

describe("with every migration", () => {
  beforeEach(() => {
    earlierSchema();
    // 0006 ends every session and connection, so the rows below are written after it.
    for (const migration of [actorDisabled, bricoleSessions, publishCredentialSources])
      db.run(migration);
    for (const [actor, suffix] of [
      [avery, "a"],
      [blake, "b"],
    ] as const) {
      credentials(actor, suffix);
      mintedCredentials(actor, suffix);
    }
    // Upgrade previously issued credentials, which must not gain a new cutoff.
    db.run(hostRoles);
    db.run(agentExpiry);
  });

  test("sign-out ends only that session, its tickets, frame cookies and publish credentials", () => {
    endSession(storage(), "session-a");
    endSession(storage(), "session-a");
    expect(alive(avery, "a")).toEqual({
      ...allAlive,
      session: 0,
      liveSession: 0,
      ticket: 0,
      cookie: 0,
      bySession: 0,
    });
    expect(alive(blake, "b")).toEqual(allAlive);
  });

  test("every credential query refuses a disabled actor, and only that actor", () => {
    db.run("UPDATE actors SET disabled_at = ? WHERE id = ?", [now, avery]);
    expect(alive(avery, "a")).toEqual(allRefused);
    expect(alive(blake, "b")).toEqual(allAlive);
  });

  test("disabling revokes connections and tokens, ends sessions and deletes publish credentials, in one go", () => {
    expect(disableCascade(run, avery, now)).toEqual({
      connections: [con("a")],
      tokens: [tok("a")],
    } as unknown as ReturnType<typeof disableCascade>);
    expect(db.query("SELECT disabled_at FROM actors WHERE id = ?").get(avery)).toEqual({
      disabled_at: now,
    });
    // Stamped by no person: the operator or the disable chose it.
    expect(
      db.query("SELECT revoked_at, revoked_by FROM connections WHERE actor = ?").all(avery),
    ).toEqual([{ revoked_at: now, revoked_by: null }]);
    expect(db.query("SELECT revoked_at FROM agent_tokens WHERE actor = ?").all(avery)).toEqual([
      { revoked_at: now },
    ]);
    expect(db.query("SELECT * FROM sessions WHERE actor = ?").all(avery)).toEqual([]);
    expect(db.query("SELECT * FROM publish_credentials WHERE actor = ?").all(avery)).toEqual([]);
    // Rows are kept, never deleted, and Blake is untouched.
    expect(db.query("SELECT count(*) AS n FROM connections").get()).toEqual({ n: 2 });
    expect(alive(blake, "b")).toEqual(allAlive);
  });

  test("enabling restores sign-in only: every credential from before the disable stays refused", () => {
    disableCascade(run, avery, now);
    db.query(enableStatement).run(avery);
    expect(db.query("SELECT disabled_at FROM actors WHERE id = ?").get(avery)).toEqual({
      disabled_at: null,
    });
    expect(alive(avery, "a")).toEqual(allRefused);
    // A new session after the enable works, as /auth/dev or /auth/access would start it.
    db.run("INSERT INTO sessions (digest, actor, created_at, expires_at) VALUES (?, ?, ?, ?)", [
      "session-new",
      avery,
      later,
      tomorrow,
    ]);
    expect(db.query(sessionActor).all("session-new", now)).toHaveLength(1);
    // And the finality triggers keep the stamps: nothing can bring a revoked one back.
    expect(() =>
      db.run("UPDATE connections SET revoked_at = NULL WHERE actor = ?", [avery]),
    ).toThrow("a revoked connection stays revoked");
    expect(() =>
      db.run("UPDATE agent_tokens SET revoked_at = NULL WHERE actor = ?", [avery]),
    ).toThrow("a revoked token stays revoked");
  });

  test("a mint that lands after the disable writes nothing, so an enable cannot revive it", () => {
    disableCascade(run, avery, now);
    const insert = db.query(insertPublishCredential);
    insert.run("late", avery, art, null, null, "session-a", "bricole:write", tomorrow);
    db.query(enableStatement).run(avery);
    expect(db.query("SELECT * FROM publish_credentials WHERE actor = ?").all(avery)).toEqual([]);
    // Minted by a session started after the enable.
    db.run("INSERT INTO sessions (digest, actor, created_at, expires_at) VALUES (?, ?, ?, ?)", [
      "session-new",
      avery,
      now,
      tomorrow,
    ]);
    insert.run("after", avery, art, null, null, "session-new", "bricole:write", tomorrow);
    expect(count(livePublishCredentialQuery, "after", art, now)).toBe(1);
  });

  test("disabling again keeps the first time and finds nothing left to revoke", () => {
    disableCascade(run, avery, now);
    expect(disableCascade(run, avery, later)).toEqual({ connections: [], tokens: [] });
    expect(db.query("SELECT disabled_at FROM actors WHERE id = ?").get(avery)).toEqual({
      disabled_at: now,
    });
    expect(db.query("SELECT revoked_at FROM connections WHERE actor = ?").all(avery)).toEqual([
      { revoked_at: now },
    ]);
  });

  test("a person revokes one connection of theirs; another's is untouched, and a second revoke keeps the first stamp", () => {
    db.query(insertConnection).run(
      con("c"),
      avery,
      "https://claude.ai/oauth/claude-code-client-metadata",
      "claude.ai",
      "Claude Code",
      "localhost",
      "bricole:read",
      mcp,
      past,
      null,
    );
    // Avery cannot revoke Blake's connection by naming it.
    db.query(revokeConnectionStatement).run(now, avery, con("b"), avery);
    expect(db.query(actorConnectionQuery).all(con("b"), avery)).toEqual([]);
    expect(alive(blake, "b").connection).toBe(1);

    db.query(revokeConnectionStatement).run(now, avery, con("a"), avery);
    db.query(revokeConnectionStatement).run(later, avery, con("a"), avery);
    expect(db.query(actorConnectionQuery).get(con("a"), avery)).toMatchObject({
      id: con("a"),
      revoked_at: now,
      revoked_by: avery,
    });
    expect(alive(avery, "a").connection).toBe(0);
    // Two connections from one app: the other keeps working.
    expect(db.query(liveConnectionQuery).all(con("c"), avery, mcp, now)).toHaveLength(1);
    // The credential minted through the revoked connection stops with it; the token's and the
    // session's do not.
    expect(alive(avery, "a")).toMatchObject({ byConnection: 0, byToken: 1, bySession: 1 });
  });

  test("revoking a token ends the publish credentials it minted, and only those", () => {
    db.run("UPDATE agent_tokens SET revoked_at = ? WHERE id = ?", [now, tok("a")]);
    expect(alive(avery, "a")).toEqual({ ...allAlive, token: 0, byToken: 0 });
    expect(alive(blake, "b")).toEqual(allAlive);
  });

  test("revoking all stamps every unrevoked connection, idle ones included, and answers those", () => {
    db.query(insertConnection).run(
      con("c"),
      avery,
      "https://chatgpt.com/oauth/client",
      "chatgpt.com",
      "ChatGPT",
      "chatgpt.com",
      "bricole:read",
      mcp,
      "2026-09-01T09:00:00.000Z",
      null,
    );
    db.query(revokeConnectionStatement).run(past, avery, con("a"), avery);
    const revoked = db.query(revokeConnectionsStatement).all(now, null, avery);
    expect(revoked).toEqual([
      expect.objectContaining({ id: con("c"), revoked_at: now, revoked_by: null }),
    ]);
    expect(
      db.query("SELECT id, revoked_at FROM connections WHERE actor = ? ORDER BY id").all(avery),
    ).toEqual([
      { id: con("a"), revoked_at: past },
      { id: con("c"), revoked_at: now },
    ]);
    expect(alive(blake, "b").connection).toBe(1);
  });

  test("the person's list holds unrevoked connections used or created within the window; the operator's holds every one", () => {
    const window = "2026-10-26T09:00:00.000Z";
    db.query(insertConnection).run(
      con("c"),
      avery,
      "https://chatgpt.com/oauth/client",
      "chatgpt.com",
      "ChatGPT",
      "chatgpt.com",
      "bricole:read",
      mcp,
      "2026-09-01T09:00:00.000Z",
      null,
    );
    db.query(insertConnection).run(
      con("d"),
      avery,
      "https://chatgpt.com/oauth/client",
      "chatgpt.com",
      "ChatGPT",
      "chatgpt.com",
      "bricole:read",
      mcp,
      "2026-09-01T09:00:00.000Z",
      null,
    );
    // c is old and never used since: idled out. d is old but used yesterday.
    db.run("UPDATE connections SET last_used_at = ? WHERE id = ?", [
      "2026-11-24T09:00:00.000Z",
      con("d"),
    ]);
    expect(ids(db.query(connectedQuery).all(avery, window, now))).toEqual([con("d"), con("a")]);
    db.query(revokeConnectionStatement).run(now, avery, con("a"), avery);
    expect(ids(db.query(connectedQuery).all(avery, window, now))).toEqual([con("d")]);
    expect(ids(db.query(everyConnectionQuery).all(avery))).toEqual([con("c"), con("d"), con("a")]);
  });
});

/**
 * The directory's own functions over SQLite, through the slice of Durable Object storage they use,
 * as object/comments.test.ts runs the artifact's: each one's checks and write share a transaction.
 */
function storage(): DurableObjectStorage {
  const values = new Map<string, unknown>();
  const sql = {
    exec(query: string, ...bindings: SQLQueryBindings[]) {
      // A Durable Object binds only SqlStorageValue; bun:sqlite would take undefined as NULL.
      if (bindings.includes(undefined as never)) throw new TypeError("undefined is not bindable");
      const rows = db.query(query).all(...bindings) as Record<string, SqlStorageValue>[];
      let next = 0;
      return {
        toArray: () => rows,
        next: () =>
          next < rows.length
            ? { done: false, value: rows[next++] }
            : { done: true, value: undefined },
      };
    },
  };
  return {
    sql,
    kv: {
      get: (key: string) => values.get(key),
      put: (key: string, value: unknown) => values.set(key, value),
    },
    transactionSync: <T>(body: () => T): T => db.transaction(body)(),
  } as unknown as DurableObjectStorage;
}

// Sessions end long after the real clock these functions read.
const far = "2099-01-01T00:00:00.000Z";
const artifact = ArtifactId.parse(art);
const session = (digest: string, actor: string) =>
  db.run("INSERT INTO sessions (digest, actor, created_at, expires_at) VALUES (?, ?, ?, ?)", [
    digest,
    actor,
    past,
    far,
  ]);
const connected = (id: string, actor: string) =>
  db
    .query(insertConnection)
    .run(
      id,
      actor,
      "https://claude.ai/oauth/claude-code-client-metadata",
      "claude.ai",
      "Claude Code",
      "localhost",
      "bricole:write",
      mcp,
      past,
      null,
    );
/** Disabled and enabled again in between, as a write that raced both would find it. */
const disabledAndEnabled = () => {
  expect(disableActor(storage(), avery, operator).ok).toBe(true);
  expect(enableActor(storage(), avery, operator).ok).toBe(true);
};
const mint = (
  digest: string,
  source: CredentialSource,
  lifetimeMs = 15 * 60_000,
): ReturnType<typeof issuePublishCredential> => {
  const credential: NewPublishCredential = {
    digest,
    actor: avery,
    artifact,
    scopes: ["bricole:write"],
    source,
  };
  return issuePublishCredential(storage(), credential, lifetimeMs);
};
/** `ms` from the real clock these functions read. */
const at = (ms: number) => new Date(Date.now() + ms).toISOString();
const minted = () => db.query("SELECT digest FROM publish_credentials ORDER BY digest").all();
const consent = (sessionDigest: string): NewConnection => ({
  actor: avery,
  managedGoogle: false,
  clientId: "https://claude.ai/oauth/claude-code-client-metadata",
  clientDomain: "claude.ai",
  clientName: "Claude Code",
  redirectHost: "localhost",
  scopes: ["bricole:read"],
  resource: mcp,
  session: sessionDigest,
});
const ended = { ok: false, error: { error: "credential-ended" } } as const;
const asAvery = (source: CredentialSource) => ({ kind: "actor", actor: avery, source }) as const;
const promote = (role: string) =>
  db.run("UPDATE actors SET host_role = ? WHERE id = ?", [role, avery]);
const operator = { kind: "operator" } as const;

describe("a write checks the credential that asked, in its own transaction", () => {
  beforeEach(() => {
    earlierSchema();
    for (const migration of [
      actorDisabled,
      bricoleSessions,
      publishCredentialSources,
      deletedArtifacts,
      hostRoles,
      artifactPreviews,
      listingGrants,
      bootstrap,
      artifactUpdated,
      artifactBase,
      artifactServed,
      sessionEmail,
      admission,
      agentExpiry,
    ])
      db.run(migration);
    for (const id of [avery, blake])
      db.run("INSERT INTO actors (id, label, host_role, created_at) VALUES (?, ?, 'creator', ?)", [
        id,
        `${id}@example.com`,
        past,
      ]);
    session("old-session", avery);
    connected(con("a"), avery);
    db.run(
      "INSERT INTO agent_tokens (id, digest, actor, issued_at) VALUES (?, 'old-token', ?, ?)",
      [tok("a"), avery, past],
    );
  });

  test("a Google employee arriving before the owner cannot bootstrap or regain a demoted role", () => {
    const issuer = "https://accounts.google.com";
    const link = (who: string, email: string) =>
      linkAccess(storage(), issuer, who, email, "initial", email);
    const employee = link("employee", "employee@example.com");
    expect(employee.hostRole).toBe("creator");
    expect(startSession(storage(), employee.id, "employee", new Date(far)).ok).toBe(true);
    expect(setupClosed(storage())).toBe(false);
    const owner = link("owner", "employee@example.com");
    expect(owner.id).not.toBe(employee.id);
    const first = startSession(storage(), owner.id, "owner", new Date(far), undefined, true);
    expect(first.ok && first.value.hostRole).toBe("admin");
    for (const actor of [owner, employee])
      expect(setHostRole(storage(), actor.id, "member", operator).ok).toBe(true);
    expect(link("employee", "changed@example.com")).toMatchObject({
      id: employee.id,
      hostRole: "member",
    });
    const again = link("owner", "owner@example.com");
    const started = startSession(storage(), again.id, "again", new Date(far), undefined, true);
    expect(started.ok && started.value.hostRole).toBe("member");
    // A standalone sign-in with a listed creator still promotes a returning member.
    expect(linkAccess(storage(), issuer, "employee", "changed@example.com", true).hostRole).toBe(
      "creator",
    );
  });

  test("offboarding survives a new Google sign-in and permanently ends the old employee credentials", () => {
    const email = "employee@example.com";
    const link = () =>
      linkAccess(storage(), "https://accounts.google.com", "employee", email, "initial", email);
    const { id } = link();
    expect(startSession(storage(), id, "employee", new Date(far), email).ok).toBe(true);
    expect(issueToken(storage(), id, "employee-token", operator, true).ok).toBe(true);
    const grant = recordConnection(storage(), {
      ...consent("employee"),
      actor: id,
      managedGoogle: true,
    });
    if (!grant.ok) throw new Error("consent refused");
    expect(liveConnection(storage(), grant.value, id, mcp)?.actor.id).toBe(id);
    expect(actorForToken(storage(), "employee-token")?.id).toBe(id);
    expect(disableActor(storage(), id, operator).ok).toBe(true);
    expect(link().id).toBe(id);
    expect(startSession(storage(), id, "again", new Date(far), email)).toEqual({
      ok: false,
      error: { error: "disabled" },
    });
    const checkEnded = () => {
      expect(actorForSession(storage(), "employee")).toBeUndefined();
      expect(actorForToken(storage(), "employee-token")).toBeUndefined();
      expect(liveConnection(storage(), grant.value, id, mcp)).toBeUndefined();
    };
    checkEnded();
    expect(enableActor(storage(), id, operator).ok).toBe(true);
    checkEnded();
  });

  test("a managed service token ends after a day and a connection after 30, including on refresh, streams and derived mints", () => {
    promote("admin");
    expect(issueToken(storage(), avery, "limited", operator, true).ok).toBe(true);
    const grant = recordConnection(storage(), { ...consent("old-session"), managedGoogle: true });
    if (!grant.ok) throw new Error("consent refused");
    const id = grant.value;
    const lifetime = db
      .query<
        { start: string; end: string },
        [string]
      >(`SELECT issued_at AS start, expires_at AS end FROM agent_tokens WHERE digest = 'limited'
      UNION ALL SELECT created_at AS start, expires_at AS end FROM connections WHERE id = ?`)
      .all(id);
    expect(lifetime.map((row) => Date.parse(row.end) - Date.parse(row.start))).toEqual([
      day,
      30 * day,
    ]);
    const token = { kind: "token", digest: "limited" } as const;
    const connection = { kind: "connection", id } as const;
    expect(issueToken(storage(), blake, "renewal", asAvery(token), true)).toEqual({
      ok: false,
      error: { error: "session-required" },
    });
    const update = (end: string) => {
      db.run("UPDATE agent_tokens SET expires_at = ? WHERE digest = 'limited'", [end]);
      db.run("UPDATE connections SET expires_at = ? WHERE id = ?", [end, id]);
    };
    const soon = at(90_000);
    update(soon);
    expect(liveConnection(storage(), id, avery, mcp)?.expiresAt).toBe(soon);
    expect(mint("token-mint", token)).toEqual({ ok: true, value: soon });
    expect(mint("grant-mint", connection)).toEqual({ ok: true, value: soon });
    expect(liveProofs(storage(), artifact, [token])).toHaveLength(1);
    update(new Date(0).toISOString());
    expect(liveConnection(storage(), id, avery, mcp)).toBeUndefined();
    expect(actorForToken(storage(), "limited")).toBeUndefined();
    const listed = listTokens(storage(), avery, operator);
    expect(listed.ok && listed.value.map((entry) => String(entry.id))).toEqual([tok("a")]);
    expect(listConnections(storage(), avery, 86_400).some((c) => c.id === id)).toBe(false);
    expect(liveProofs(storage(), artifact, [token])).toEqual([]);
    expect(listActors(storage(), asAvery(token))).toEqual(ended);
    expect(mint("new-token-mint", token)).toEqual(ended);
    expect(mint("new-grant-mint", connection)).toEqual(ended);
    for (const digest of ["token-mint", "grant-mint"])
      expect(livePublishCredential(storage(), digest, artifact)).toBeUndefined();
    expect(actorForToken(storage(), "old-token")?.id).toBe(avery);
    expect(
      issueToken(storage(), blake, "normal", asAvery({ kind: "token", digest: "old-token" }), false)
        .ok,
    ).toBe(true);
    expect(db.query("SELECT expires_at FROM agent_tokens WHERE digest = 'normal'").get()).toEqual({
      expires_at: null,
    });
  });

  test("signing in again extends only the person's own live connections that have an end", () => {
    const soon = at(90_000);
    const over = at(-1_000);
    const distant = at(40 * day);
    for (const [name, actor, end] of [
      ["c", avery, soon],
      ["d", avery, over],
      ["e", avery, soon],
      ["f", avery, distant],
      ["g", blake, soon],
    ] as const) {
      connected(con(name), actor);
      db.run("UPDATE connections SET expires_at = ? WHERE id = ?", [end, con(name)]);
    }
    db.run("UPDATE connections SET revoked_at = ?, revoked_by = ? WHERE id = ?", [
      past,
      avery,
      con("e"),
    ]);
    expect(issueToken(storage(), avery, "limited", operator, true).ok).toBe(true);
    const tokenEnd = actorForToken(storage(), "limited")?.tokenEnd;
    const before = Date.now();
    expect(startSession(storage(), avery, "again", new Date(far)).ok).toBe(true);
    const endOf = (name: string) =>
      db
        .query<{ end: string | null }, [string]>(
          "SELECT expires_at AS end FROM connections WHERE id = ?",
        )
        .get(con(name))?.end;
    const extended = Date.parse(endOf("c") ?? "");
    expect(extended).toBeGreaterThanOrEqual(before + 30 * day);
    expect(extended).toBeLessThanOrEqual(Date.now() + 30 * day);
    expect(["a", "d", "e", "f", "g"].map(endOf)).toEqual([null, over, soon, distant, soon]);
    expect(actorForToken(storage(), "limited")?.tokenEnd).toBe(tokenEnd);
  });

  test("a mint by a live session, token or connection is recorded", () => {
    expect(mint("m1", { kind: "session", digest: "old-session" }).ok).toBe(true);
    expect(mint("m2", { kind: "token", digest: "old-token" }).ok).toBe(true);
    expect(mint("m3", { kind: "connection", id: ConnectionId.parse(con("a")) }).ok).toBe(true);
    expect(minted()).toEqual([{ digest: "m1" }, { digest: "m2" }, { digest: "m3" }]);
    // Each row names its source: the session by its digest, the token by its tok_ ID.
    expect(
      db
        .query(
          "SELECT digest, connection, source_token, source_session FROM publish_credentials ORDER BY digest",
        )
        .all(),
    ).toEqual([
      { digest: "m1", connection: null, source_token: null, source_session: "old-session" },
      { digest: "m2", connection: null, source_token: tok("a"), source_session: null },
      { digest: "m3", connection: con("a"), source_token: null, source_session: null },
    ]);
    for (const digest of ["m1", "m2", "m3"])
      expect(livePublishCredential(storage(), digest, artifact)?.actor.id).toBe(avery);
    // The event log names a token's mint by the token's tok_ ID.
    expect(String(livePublishCredential(storage(), "m2", artifact)?.sourceToken)).toBe(tok("a"));
    for (const digest of ["m1", "m3"])
      expect(livePublishCredential(storage(), digest, artifact)?.sourceToken).toBeUndefined();
    const token = actorForToken(storage(), "old-token");
    expect([token?.id, String(token?.token)]).toEqual([avery, tok("a")]);
  });

  test("a session's mint expires with the session when that is sooner than 15 minutes", () => {
    const ending = at(5 * 60_000);
    db.run("INSERT INTO sessions (digest, actor, created_at, expires_at) VALUES (?, ?, ?, ?)", [
      "ending-session",
      avery,
      past,
      ending,
    ]);
    expect(mint("m1", { kind: "session", digest: "ending-session" })).toEqual({
      ok: true,
      value: ending,
    });
    // A session that outlives the 15 minutes leaves the lifetime as it is.
    const long = mint("m2", { kind: "session", digest: "old-session" });
    expect(long.ok && long.value > at(14 * 60_000) && long.value <= at(15 * 60_000)).toBe(true);
  });

  test("a lowered lifetimes.publishCredentialSeconds stamps a new mint, and one already minted keeps its end", () => {
    const before = mint("m1", { kind: "session", digest: "old-session" });
    const shorter = mint("m2", { kind: "session", digest: "old-session" }, 2 * 60_000);
    expect(shorter.ok && shorter.value > at(60_000) && shorter.value <= at(2 * 60_000)).toBe(true);
    expect(
      db.query("SELECT expires_at FROM publish_credentials WHERE digest = 'm1'").get(),
    ).toEqual({ expires_at: before.ok ? before.value : null });
  });

  test("a credential stops working once the token or session that minted it ends; another session's goes on", () => {
    session("other-session", avery);
    mint("m1", { kind: "session", digest: "old-session" });
    mint("m2", { kind: "token", digest: "old-token" });
    mint("m3", { kind: "session", digest: "other-session" });
    db.run("DELETE FROM sessions WHERE digest = 'old-session'");
    db.run("UPDATE agent_tokens SET revoked_at = ? WHERE id = ?", [now, tok("a")]);
    expect(livePublishCredential(storage(), "m1", artifact)).toBeUndefined();
    expect(livePublishCredential(storage(), "m2", artifact)).toBeUndefined();
    expect(livePublishCredential(storage(), "m3", artifact)?.actor.id).toBe(avery);
  });

  test("a mint whose session, token or connection a disable ended is refused and records nothing, even after an enable", () => {
    disabledAndEnabled();
    expect(mint("m1", { kind: "session", digest: "old-session" })).toEqual(ended);
    expect(mint("m2", { kind: "token", digest: "old-token" })).toEqual(ended);
    expect(mint("m3", { kind: "connection", id: ConnectionId.parse(con("a")) })).toEqual(ended);
    expect(minted()).toEqual([]);
    // A session started after the enable mints as before.
    session("new-session", avery);
    expect(mint("m4", { kind: "session", digest: "new-session" }).ok).toBe(true);
  });

  test("a mint by a disabled actor's live-looking credential, by another's, or by a publish credential is refused", () => {
    session("blake-session", blake);
    expect(mint("m1", { kind: "session", digest: "blake-session" })).toEqual(ended);
    expect(mint("m2", { kind: "publish-credential" })).toEqual(ended);
    db.run("UPDATE actors SET disabled_at = ? WHERE id = ?", [now, avery]);
    expect(mint("m3", { kind: "session", digest: "old-session" })).toEqual(ended);
    expect(minted()).toEqual([]);
  });

  test("an approval whose session a disable ended records no connection, even after an enable", () => {
    disabledAndEnabled();
    const before = db.query("SELECT count(*) AS n FROM connections").get();
    expect(recordConnection(storage(), consent("old-session"))).toEqual(ended);
    expect(db.query("SELECT count(*) AS n FROM connections").get()).toEqual(before);
    session("new-session", avery);
    expect(recordConnection(storage(), consent("new-session")).ok).toBe(true);
  });

  test("an artifact connection needs a grant, unless the artifact itself let the person in", () => {
    const ungranted = ArtifactId.parse(`art_${"g".repeat(26)}`);
    const asked = { ...consent("old-session"), artifact: ungranted };
    const refused = { ok: false, error: { error: "not-member" } } as const;
    expect(recordConnection(storage(), asked)).toEqual(refused);
    expect(recordConnection(storage(), { ...asked, admitted: false })).toEqual(refused);
    expect(recordConnection(storage(), { ...asked, admitted: true }).ok).toBe(true);
    // Being let in replaces the grant only, never the live session that approved.
    const signedOut = { ...asked, admitted: true, session: "no-session" };
    expect(recordConnection(storage(), signedOut)).toEqual(ended);
  });

  test("a disconnect whose session a disable ended revokes nothing made after the enable", () => {
    disabledAndEnabled();
    session("new-session", avery);
    connected(con("n"), avery);
    const old = { session: "old-session" };
    expect(revokeConnection(storage(), avery, ConnectionId.parse(con("n")), old)).toEqual(ended);
    expect(revokeConnections(storage(), avery, old)).toEqual(ended);
    expect(count(liveConnectionQuery, con("n"), avery, mcp, now)).toBe(1);
    // The new session disconnects, stamping the person; the operator needs no session.
    const one = revokeConnection(storage(), avery, ConnectionId.parse(con("n")), {
      session: "new-session",
    });
    expect(one.ok && one.value.revokedBy).toBe(avery);
    connected(con("o"), avery);
    const all = revokeConnections(storage(), avery, operator);
    expect(all.ok && all.value.map((c) => [String(c.id), c.revokedBy])).toEqual([[con("o"), null]]);
  });

  // An admin acts with its own credential and role, both checked in the write's
  // transaction, and is the one a revocation names.
  const bySession = asAvery({ kind: "session", digest: "old-session" });
  const byToken = asAvery({ kind: "token", digest: "old-token" });

  test("an admin's revocation and disable name the admin; the operator token names nobody", () => {
    promote("admin");
    connected(con("m"), blake);
    const one = revokeConnection(storage(), blake, ConnectionId.parse(con("m")), bySession);
    expect(one.ok && one.value.revokedBy).toBe(avery);
    connected(con("n"), blake);
    const disabled = disableActor(storage(), blake, byToken);
    expect(disabled.ok && disabled.value.revokedConnections).toEqual([
      ConnectionId.parse(con("n")),
    ]);
    expect(db.query("SELECT revoked_by FROM connections WHERE id = ?").get(con("n"))).toEqual({
      revoked_by: avery,
    });
    connected(con("o"), avery);
    const all = revokeConnections(storage(), avery, operator);
    expect(all.ok && all.value.map((c) => c.revokedBy)).toEqual([null, null]);
  });

  test("a write by an actor whose role no longer holds the action, or whose credential ended, changes nothing", () => {
    // A creator may create artifacts, never manage people.
    const refused = { ok: false, error: { error: "not-permitted" } } as const;
    expect(disableActor(storage(), blake, bySession)).toEqual(refused);
    connected(con("m"), blake);
    expect(revokeConnections(storage(), blake, byToken)).toEqual(refused);
    promote("admin");
    // Another person's session, a revoked token, or a delegated connection never acts here.
    session("blake-session", blake);
    const borrowed = asAvery({ kind: "session", digest: "blake-session" });
    expect(disableActor(storage(), blake, borrowed)).toEqual(ended);
    expect(
      disableActor(
        storage(),
        blake,
        asAvery({ kind: "connection", id: ConnectionId.parse(con("a")) }),
      ),
    ).toEqual(ended);
    db.run("UPDATE agent_tokens SET revoked_at = ? WHERE id = ?", [now, tok("a")]);
    expect(enableActor(storage(), blake, byToken)).toEqual(ended);
    expect(count(liveConnectionQuery, con("m"), blake, mcp, now)).toBe(1);
    expect(db.query("SELECT disabled_at FROM actors WHERE id = ?").get(blake)).toEqual({
      disabled_at: null,
    });
  });

  test("an actor may not demote or disable the last enabled admin, themselves included; the operator may", () => {
    promote("admin");
    const lastAdmin = { ok: false, error: { error: "last-admin" } } as const;
    expect(setHostRole(storage(), avery, "creator", bySession)).toEqual(lastAdmin);
    expect(disableActor(storage(), avery, byToken)).toEqual(lastAdmin);
    // Naming itself admin again leaves an admin, so it is not refused.
    expect(setHostRole(storage(), avery, "admin", bySession).ok).toBe(true);
    // With a second enabled admin, either may step down.
    db.run("UPDATE actors SET host_role = 'admin' WHERE id = ?", [blake]);
    const stepped = setHostRole(storage(), avery, "member", bySession);
    expect(stepped.ok && stepped.value.hostRole).toBe("member");
    // A disabled admin does not count: Blake, the only enabled one, is the last again.
    db.run("UPDATE actors SET host_role = 'admin' WHERE id = ?", [avery]);
    db.run("UPDATE actors SET disabled_at = ? WHERE id = ?", [now, blake]);
    expect(setHostRole(storage(), avery, "member", bySession)).toEqual(lastAdmin);
    // The operator token recovers any host, so it may leave none.
    expect(setHostRole(storage(), avery, "member", operator).ok).toBe(true);
    expect(
      db
        .query("SELECT count(*) AS n FROM actors WHERE host_role = 'admin' AND disabled_at IS NULL")
        .get(),
    ).toEqual({ n: 0 });
  });

  test("a quota refusal reserves no key and a reserved ID never spends another create", () => {
    const store = storage();
    const other = ArtifactId.parse(`art_${"q".repeat(26)}`);
    const defaults = { creates: 1, publishes: null, uploadBytes: 5, appRuns: null };
    const quota = { defaults, bytes: 5 };
    expect(acceptCreate(store, bySession, "first", artifact, { defaults, bytes: 6 })).toMatchObject(
      {
        ok: false,
        error: { error: "too-large" },
      },
    );
    expect(db.query("SELECT request_key FROM create_keys").all()).toEqual([]);
    expect(acceptCreate(store, bySession, "first", other, quota)).toEqual({
      ok: true,
      value: other,
    });
    expect(acceptCreate(store, byToken, "first", artifact, quota)).toEqual({
      ok: true,
      value: other,
    });
    expect(
      acceptCreate(store, bySession, "second", artifact, { defaults, bytes: 0 }),
    ).toMatchObject({
      ok: false,
      error: { error: "too-large" },
    });
    expect(db.query("SELECT request_key FROM create_keys").all()).toEqual([
      { request_key: "first" },
    ]);
  });

  test("a create is accepted only while the creator's role and credential hold, reserving its key in the same transaction", () => {
    const proposed = ArtifactId.parse(`art_${"p".repeat(26)}`);
    const other = ArtifactId.parse(`art_${"q".repeat(26)}`);
    const viaConnection = asAvery({ kind: "connection", id: ConnectionId.parse(con("a")) });
    expect(acceptCreate(storage(), bySession, undefined, proposed)).toEqual({
      ok: true,
      value: proposed,
    });
    // A delegated creator may create: artifacts.create carries bricole:write.
    expect(acceptCreate(storage(), viaConnection, "k1", proposed)).toEqual({
      ok: true,
      value: proposed,
    });
    expect(acceptCreate(storage(), byToken, "k1", other)).toEqual({ ok: true, value: proposed });
    // Demoted mid-request: nothing is accepted or reserved.
    promote("member");
    expect(acceptCreate(storage(), bySession, "k2", other)).toEqual({
      ok: false,
      error: { error: "not-permitted" },
    });
    promote("creator");
    db.run("UPDATE connections SET revoked_at = ? WHERE id = ?", [now, con("a")]);
    expect(acceptCreate(storage(), viaConnection, "k2", other)).toEqual(ended);
    expect(db.query("SELECT request_key FROM create_keys").all()).toEqual([{ request_key: "k1" }]);
  });

  test("a host read checks its admin in its own transaction: a demoted admin reads nothing", () => {
    promote("admin");
    expect(listActors(storage(), bySession).ok).toBe(true);
    const tokens = listTokens(storage(), avery, byToken);
    expect(tokens.ok && tokens.value.map((token) => String(token.id))).toEqual([tok("a")]);
    expect(listAllConnections(storage(), avery, bySession).ok).toBe(true);
    // Demoted after the edge's gate passed: the directory itself refuses.
    db.run("UPDATE actors SET host_role = 'admin' WHERE id = ?", [blake]);
    promote("member");
    const refused = { ok: false, error: { error: "not-permitted" } } as const;
    expect(listActors(storage(), bySession)).toEqual(refused);
    expect(listTokens(storage(), avery, byToken)).toEqual(refused);
    expect(listAllConnections(storage(), avery, bySession)).toEqual(refused);
    // A connection never carries credentials.manage, whatever its person's role.
    promote("admin");
    const viaConnection = asAvery({ kind: "connection", id: ConnectionId.parse(con("a")) });
    expect(listTokens(storage(), avery, viaConnection)).toEqual(ended);
    expect(listTokens(storage(), blake, operator).ok).toBe(true);
  });

  test("a backfill's resend writes the listing only while its admin holds host.maintain", () => {
    const display = {
      id: ArtifactId.parse(art),
      title: "Fictional plan",
      revision: Revision.parse(2),
      preview: null,
    };
    const rows = [{ actor: blake, role: "viewer" as const, since: past, seq: 1 }];
    expect(applyResend(storage(), display, rows, bySession)).toEqual({
      ok: false,
      error: { error: "not-permitted" },
    });
    expect(db.query("SELECT count(*) AS n FROM memberships").get()).toEqual({ n: 0 });
    promote("admin");
    expect(applyResend(storage(), display, rows, bySession).ok).toBe(true);
    expect(applyResend(storage(), display, rows, operator).ok).toBe(true);
    // A delivery from an artifact object older than the preview field leaves it out.
    const older = {
      id: ArtifactId.parse(`art_${"b".repeat(26)}`),
      title: "Older",
      revision: Revision.parse(1),
    };
    expect(applyResend(storage(), older, [], operator).ok).toBe(true);
    expect(run("SELECT id, preview FROM artifacts ORDER BY id")).toEqual([
      { id: art, preview: null },
      { id: older.id, preview: null },
    ]);
    expect(db.query("SELECT actor, role FROM memberships").all()).toEqual([
      { actor: blake, role: "viewer" },
    ]);
  });
});
