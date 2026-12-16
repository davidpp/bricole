// Applied migration: its statements never change; its comments may. Append a new file to the list
// in migrate.ts instead.
// Connections: one row per consent a person gave an app acting for them, named by a
// stable con_ ID. The directory row is the authority on whether a delegated token still works; the
// OAuth library's KV store only holds the tokens. Revoked by a stamp, never deleted, because stored
// comments and revisions will name them. The SQL text below is kept byte for byte, its comments
// included: `resource` is also <origin>/api, and `client_id` also the ID of the host's own CLI
// client, which has no domain.
export const connections = `
CREATE TABLE connections (
  id TEXT PRIMARY KEY CHECK (id GLOB 'con_*' AND length(id) = 30),
  actor TEXT NOT NULL REFERENCES actors (id),
  -- The Client ID Metadata Document URL, and the host that published it.
  client_id TEXT NOT NULL,
  client_domain TEXT,
  -- What the app calls itself: self-declared, shown only in quotes.
  client_name TEXT NOT NULL,
  redirect_host TEXT NOT NULL,
  -- The approved scopes, space-separated as OAuth writes them.
  scopes TEXT NOT NULL,
  -- The one protected resource the consent was for: <origin>/mcp or <origin>/a/{id}/mcp.
  resource TEXT NOT NULL,
  created_at TEXT NOT NULL,
  -- Written at most once an hour, so a busy agent does not write the directory on every call.
  last_used_at TEXT,
  revoked_at TEXT,
  revoked_by TEXT REFERENCES actors (id)
);

CREATE INDEX connections_actor ON connections (actor, created_at);

CREATE TRIGGER connection_id_immutable BEFORE UPDATE OF id ON connections
BEGIN SELECT RAISE(ABORT, 'connection IDs are immutable'); END;
CREATE TRIGGER connection_revocation_final BEFORE UPDATE OF revoked_at ON connections
WHEN OLD.revoked_at IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'a revoked connection stays revoked'); END;
CREATE TRIGGER connections_kept BEFORE DELETE ON connections
BEGIN SELECT RAISE(ABORT, 'connections are revoked, never deleted'); END;
`;
