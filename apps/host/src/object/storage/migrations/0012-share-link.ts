// Applied migration: its statements never change; its comments may. Append a new file to the list
// in migrate.ts instead.
// The artifact's share link, the anonymous visits it opens, their entry tickets and the
// password throttle. `origin_digest` is the visit's cookie on the artifact's visitor origin, which
// /__bricole/enter sets from a spent ticket: the browser holds one there, so the visit holds one.
export const shareLink = `
CREATE TABLE share_link (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  secret TEXT,
  version INTEGER NOT NULL CHECK (version >= 1),
  expires_at TEXT,
  password_hash BLOB,
  password_salt BLOB,
  password_iterations INTEGER,
  password_version INTEGER NOT NULL DEFAULT 0,
  changed_by TEXT NOT NULL,
  changed_at TEXT NOT NULL,
  CHECK ((password_hash IS NULL) = (password_salt IS NULL)
     AND (password_hash IS NULL) = (password_iterations IS NULL))
);

CREATE TABLE link_visits (
  digest TEXT PRIMARY KEY,
  origin_digest TEXT UNIQUE,
  link_version INTEGER NOT NULL,
  password_version INTEGER NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE link_tickets (
  digest TEXT PRIMARY KEY,
  visit TEXT NOT NULL UNIQUE REFERENCES link_visits (digest) ON DELETE CASCADE,
  expires_at TEXT NOT NULL
);

CREATE TABLE link_throttle (
  client TEXT PRIMARY KEY,
  failures INTEGER NOT NULL,
  retry_at TEXT,
  last_at TEXT NOT NULL
);
`;
