// Applied migration: its statements never change; its comments may. Append a new file to the list
// in migrate.ts instead.
// Minted publish credentials: random, kept as the digest the edge computed, bound to
// the actor, one artifact, the minting connection (NULL when a pat_ token or a session minted it)
// and the scopes the minting call carried. They live 15 minutes; each mint deletes expired rows.
export const publishCredentials = `
CREATE TABLE publish_credentials (
  digest TEXT PRIMARY KEY,
  actor TEXT NOT NULL REFERENCES actors (id),
  artifact TEXT NOT NULL,
  connection TEXT REFERENCES connections (id),
  -- Space-separated, as connections keep theirs.
  scopes TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE INDEX publish_credentials_expiry ON publish_credentials (expires_at);
`;
