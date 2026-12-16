// Applied migration: its statements never change; its comments may. Append a new file to the list
// in migrate.ts instead.
// The squashed schema for the directory, after the wipe (provisional): identity, the listing
// index, and the
// tables later slices fill: create-key reservations, entry tickets and artifact
// sessions. Every credential is kept only as the SHA-256 digest the edge computed.
export const directory = `
CREATE TABLE actors (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  can_create INTEGER NOT NULL CHECK (can_create IN (0, 1)),
  created_at TEXT NOT NULL
);

-- An Access identity is its issuer and subject. Emails never link identities.
CREATE TABLE access_links (
  issuer TEXT NOT NULL,
  subject TEXT NOT NULL,
  actor TEXT NOT NULL REFERENCES actors (id),
  linked_at TEXT NOT NULL,
  PRIMARY KEY (issuer, subject)
);

-- Service-agent tokens: a stable, non-secret tok_ ID the operator names each by, and a
-- revocation stamped rather than deleted, so an agent whose tokens are all revoked still reads as
-- an agent.
CREATE TABLE agent_tokens (
  id TEXT PRIMARY KEY CHECK (id GLOB 'tok_*' AND length(id) = 30),
  digest TEXT NOT NULL UNIQUE,
  actor TEXT NOT NULL REFERENCES actors (id),
  issued_at TEXT NOT NULL,
  revoked_at TEXT
);

CREATE INDEX agent_tokens_actor ON agent_tokens (actor, issued_at);

-- Browser sessions on the host's origin.
CREATE TABLE sessions (
  digest TEXT PRIMARY KEY,
  actor TEXT NOT NULL REFERENCES actors (id),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE INDEX sessions_expiry ON sessions (expires_at);

-- An entry ticket: random, bound to the actor, the artifact and the session, usable once within
-- 60 seconds, carried by POST from the host's entry page to the artifact's origin.
CREATE TABLE entry_tickets (
  digest TEXT PRIMARY KEY,
  actor TEXT NOT NULL REFERENCES actors (id),
  artifact TEXT NOT NULL,
  session TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT
);

CREATE INDEX entry_tickets_expiry ON entry_tickets (expires_at);

-- The artifact cookie on one artifact's origin, bound to its parent session, which it never
-- outlives: signing out or the session expiring ends it.
CREATE TABLE artifact_sessions (
  digest TEXT PRIMARY KEY,
  actor TEXT NOT NULL REFERENCES actors (id),
  artifact TEXT NOT NULL,
  session TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE INDEX artifact_sessions_session ON artifact_sessions (session);

-- A create retried with the same key gets the same artifact: the edge reserves the
-- pair here, then creates on that ID.
CREATE TABLE create_keys (
  actor TEXT NOT NULL REFERENCES actors (id),
  request_key TEXT NOT NULL,
  artifact TEXT NOT NULL UNIQUE,
  reserved_at TEXT NOT NULL,
  PRIMARY KEY (actor, request_key)
);

-- The listing index: who holds a role on which artifact, delivered from each artifact's outbox,
-- each artifact object staying the authority on its grants.
CREATE TABLE memberships (
  actor TEXT NOT NULL,
  artifact TEXT NOT NULL,
  -- NULL marks a removed membership: a tombstone that keeps its sequence number, so a delayed
  -- addition with an older one cannot bring the row back. Its relation is NULL, so no listing
  -- reads it.
  role TEXT CHECK (role IN ('viewer', 'contributor', 'editor', 'owner')),
  relation TEXT GENERATED ALWAYS AS (
    CASE WHEN role IS NULL THEN NULL WHEN role = 'owner' THEN 'owned' ELSE 'shared' END
  ) VIRTUAL,
  -- When the actor joined: set on insert only, so a role change keeps the row where it was listed.
  since TEXT NOT NULL,
  -- The artifact's sequence number of the update this row reflects. An update applies only with a
  -- higher one, so a delayed older update cannot undo a newer one.
  seq INTEGER NOT NULL CHECK (seq >= 1),
  PRIMARY KEY (actor, artifact)
);

CREATE INDEX memberships_listing ON memberships (actor, relation, since DESC, artifact DESC);
CREATE INDEX memberships_owners ON memberships (artifact, role, since);

-- What every member's listing shows of one artifact. Its owners are its owner memberships, so an
-- artifact may have several and they can change. The head revision orders updates.
CREATE TABLE artifacts (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision >= 1)
);

-- An actor's ID never changes, and actors are never deleted: grants and comments name them.
CREATE TRIGGER actor_id_immutable BEFORE UPDATE OF id ON actors
BEGIN SELECT RAISE(ABORT, 'actor IDs are immutable'); END;
CREATE TRIGGER actors_kept BEFORE DELETE ON actors
BEGIN SELECT RAISE(ABORT, 'actors are never deleted'); END;
-- A revocation is final: the time is set once and the row is kept.
CREATE TRIGGER agent_token_revocation_final BEFORE UPDATE OF revoked_at ON agent_tokens
WHEN OLD.revoked_at IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'a revoked token stays revoked'); END;
CREATE TRIGGER agent_tokens_kept BEFORE DELETE ON agent_tokens
BEGIN SELECT RAISE(ABORT, 'agent tokens are revoked, never deleted'); END;
-- A create key names one artifact for good.
CREATE TRIGGER create_keys_immutable BEFORE UPDATE ON create_keys
BEGIN SELECT RAISE(ABORT, 'create keys are immutable'); END;
`;
