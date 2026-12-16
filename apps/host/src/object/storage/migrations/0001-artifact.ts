// Applied migration: its statements never change; its comments may. Append a new file to the list
// in migrate.ts instead.
// The squashed schema, for an artifact object created after the wipe (provisional): one file
// with every table bundles, grants and comments need, so later slices append and
// none edits this.
export const artifact = `
-- A revision is a bundle: its manifest's fields here, its files as rows. The manifest
-- column holds the canonical JSON of every field but files; manifest_digest is the whole
-- manifest's SHA-256 under RFC 8785, by which retries and rollbacks are recognised.
CREATE TABLE revisions (
  revision INTEGER PRIMARY KEY CHECK (revision >= 1),
  title TEXT NOT NULL,
  author TEXT NOT NULL,
  via TEXT,
  manifest TEXT NOT NULL,
  manifest_digest TEXT NOT NULL,
  rollback_of INTEGER REFERENCES revisions (revision),
  created_at TEXT NOT NULL
);

CREATE INDEX revisions_manifest_digest ON revisions (manifest_digest, revision);

-- Content-addressed bytes, stored once per artifact however many revisions list them, in 1 MiB
-- chunks because no single value can hold a file. A blob no revision lists may be
-- deleted 24 hours after upload; one a revision lists is held by revision_files' key.
CREATE TABLE blobs (
  digest TEXT PRIMARY KEY,
  size INTEGER NOT NULL CHECK (size >= 0),
  created_at TEXT NOT NULL
);

CREATE TABLE blob_chunks (
  digest TEXT NOT NULL REFERENCES blobs (digest),
  seq INTEGER NOT NULL CHECK (seq >= 0),
  bytes BLOB NOT NULL,
  PRIMARY KEY (digest, seq)
);

CREATE TABLE revision_files (
  revision INTEGER NOT NULL REFERENCES revisions (revision),
  position INTEGER NOT NULL CHECK (position >= 0),
  path TEXT NOT NULL,
  digest TEXT NOT NULL REFERENCES blobs (digest),
  size INTEGER NOT NULL CHECK (size >= 0),
  type TEXT NOT NULL,
  PRIMARY KEY (revision, path),
  UNIQUE (revision, position)
);

CREATE INDEX revision_files_digest ON revision_files (digest);

-- The validated tool registry of a revision that sets mcp, as JSON.
CREATE TABLE revision_tools (
  revision INTEGER PRIMARY KEY REFERENCES revisions (revision),
  registry TEXT NOT NULL
);

-- One row: the object holds exactly one artifact. A create with a request key stores it with the
-- create digest, the SHA-256 of the canonical {title, manifestDigest, via}, so a repeat compares.
CREATE TABLE artifact (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  id TEXT NOT NULL,
  head INTEGER NOT NULL REFERENCES revisions (revision),
  created_by TEXT NOT NULL,
  request_key TEXT,
  create_digest TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- A binding is provisioned at the first publish that declares it and never removed.
CREATE TABLE provisioned_bindings (
  binding TEXT PRIMARY KEY CHECK (binding IN ('database', 'files', 'live')),
  provisioned_at TEXT NOT NULL
);

-- The protected migration history, which app code cannot reach. An attempt claims a
-- position by inserting a pending row with its own nonce; an applied row never changes.
CREATE TABLE migration_history (
  position INTEGER PRIMARY KEY CHECK (position >= 0),
  name TEXT NOT NULL,
  digest TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending', 'applied')),
  attempt TEXT NOT NULL,
  recorded_at TEXT NOT NULL
);

-- A position where the records disagree: publishing stays refused until an owner repairs it.
CREATE TABLE migration_divergence (
  position INTEGER PRIMARY KEY CHECK (position >= 0),
  found TEXT NOT NULL,
  recorded_at TEXT NOT NULL
);

-- One grant per actor; an artifact keeps at least one owner, checked in each change's transaction.
-- removal_seq marks a deny-first removal in progress: the sequence number of the
-- tombstone sent to the directory, cleared when the grant is deleted or the removal cancelled.
CREATE TABLE grants (
  actor TEXT PRIMARY KEY,
  role TEXT NOT NULL CHECK (role IN ('viewer', 'contributor', 'editor', 'owner')),
  granted_by TEXT NOT NULL,
  granted_at TEXT NOT NULL,
  removal_seq INTEGER
);

-- The outbox to the directory's listing index. Each grant change, a removal
-- included (role NULL), appends the membership the index should hold and who made the change.
-- Rows are kept: seq never repeats, and an actor's first row gives the since a role change keeps.
CREATE TABLE catalog_updates (
  seq INTEGER PRIMARY KEY CHECK (seq >= 1),
  actor TEXT NOT NULL,
  role TEXT CHECK (role IN ('viewer', 'contributor', 'editor', 'owner')),
  since TEXT NOT NULL,
  changed_by TEXT NOT NULL,
  recorded_at TEXT NOT NULL
);

CREATE INDEX catalog_updates_actor ON catalog_updates (actor, seq);

-- How far the directory has acknowledged: every update up to seq, and the display row as of head
-- revision.
CREATE TABLE listing_delivery (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  seq INTEGER NOT NULL CHECK (seq >= 0),
  revision INTEGER NOT NULL CHECK (revision >= 0)
);

-- Comments. One counter numbers every change, posts, resolves and reopens, so one
-- after number orders the whole feed and a reopen lands after anything already processed.
CREATE TABLE comment_counter (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  last INTEGER NOT NULL CHECK (last >= 0)
);

CREATE TABLE comments (
  seq INTEGER PRIMARY KEY,
  id TEXT NOT NULL UNIQUE,
  author TEXT NOT NULL,
  via TEXT,
  revision INTEGER NOT NULL REFERENCES revisions (revision),
  -- Canonical JSON of the CommentTarget; NULL on a reply. Its selector kinds are persisted data,
  -- so they are append-only: every later host must still decode them.
  target TEXT,
  in_reply_to TEXT REFERENCES comments (id),
  body TEXT NOT NULL,
  created_at TEXT NOT NULL,
  CHECK ((target IS NULL) <> (in_reply_to IS NULL))
);

CREATE INDEX comments_thread ON comments (in_reply_to, seq);

-- Append-only: a thread's state is its latest row, whose seq is the thread's resolution version.
CREATE TABLE comment_resolutions (
  seq INTEGER PRIMARY KEY,
  comment TEXT NOT NULL REFERENCES comments (id),
  resolved INTEGER NOT NULL CHECK (resolved IN (0, 1)),
  actor TEXT NOT NULL,
  via TEXT,
  at TEXT NOT NULL
);

CREATE INDEX comment_resolutions_comment ON comment_resolutions (comment, seq);

-- One receipt per successful post or resolution, no-ops included, keyed by each actor's own keys,
-- so one key can never name two different requests across both operations.
CREATE TABLE comment_receipts (
  actor TEXT NOT NULL,
  request_key TEXT NOT NULL,
  request TEXT NOT NULL,
  comment TEXT NOT NULL REFERENCES comments (id),
  PRIMARY KEY (actor, request_key)
);

-- What app code logged and its uncaught failures, outside the app's own database.
-- App code can add entries but not rewrite them; retention deletes the oldest.
CREATE TABLE logs (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  level TEXT NOT NULL CHECK (level IN ('debug', 'info', 'log', 'warn', 'error')),
  message TEXT NOT NULL,
  tool TEXT
);

CREATE INDEX logs_at ON logs (at);

-- Saved revisions, their files and registries, applied history, the outbox, comments, their
-- resolutions and receipts, log entries and the artifact's identity never change.
CREATE TRIGGER revisions_immutable BEFORE UPDATE ON revisions
BEGIN SELECT RAISE(ABORT, 'revisions are immutable'); END;
CREATE TRIGGER revisions_kept BEFORE DELETE ON revisions
BEGIN SELECT RAISE(ABORT, 'revisions are immutable'); END;
CREATE TRIGGER revision_files_immutable BEFORE UPDATE ON revision_files
BEGIN SELECT RAISE(ABORT, 'revision files are immutable'); END;
CREATE TRIGGER revision_files_kept BEFORE DELETE ON revision_files
BEGIN SELECT RAISE(ABORT, 'revision files are immutable'); END;
CREATE TRIGGER revision_tools_immutable BEFORE UPDATE ON revision_tools
BEGIN SELECT RAISE(ABORT, 'tool registries are immutable'); END;
CREATE TRIGGER revision_tools_kept BEFORE DELETE ON revision_tools
BEGIN SELECT RAISE(ABORT, 'tool registries are immutable'); END;
CREATE TRIGGER migration_history_applied_immutable BEFORE UPDATE ON migration_history
WHEN OLD.state = 'applied'
BEGIN SELECT RAISE(ABORT, 'applied migrations are immutable'); END;
CREATE TRIGGER migration_history_applied_kept BEFORE DELETE ON migration_history
WHEN OLD.state = 'applied'
BEGIN SELECT RAISE(ABORT, 'applied migrations are immutable'); END;
CREATE TRIGGER artifact_identity_immutable
BEFORE UPDATE OF id, created_by, request_key, create_digest, created_at ON artifact
BEGIN SELECT RAISE(ABORT, 'the artifact ID and its create are immutable'); END;
CREATE TRIGGER catalog_updates_immutable BEFORE UPDATE ON catalog_updates
BEGIN SELECT RAISE(ABORT, 'catalog updates are immutable'); END;
CREATE TRIGGER catalog_updates_kept BEFORE DELETE ON catalog_updates
BEGIN SELECT RAISE(ABORT, 'catalog updates are kept'); END;
CREATE TRIGGER comments_immutable BEFORE UPDATE ON comments
BEGIN SELECT RAISE(ABORT, 'comments are immutable'); END;
CREATE TRIGGER comments_kept BEFORE DELETE ON comments
BEGIN SELECT RAISE(ABORT, 'comments are immutable'); END;
CREATE TRIGGER comment_resolutions_immutable BEFORE UPDATE ON comment_resolutions
BEGIN SELECT RAISE(ABORT, 'resolutions are immutable'); END;
CREATE TRIGGER comment_resolutions_kept BEFORE DELETE ON comment_resolutions
BEGIN SELECT RAISE(ABORT, 'resolutions are immutable'); END;
CREATE TRIGGER comment_receipts_immutable BEFORE UPDATE ON comment_receipts
BEGIN SELECT RAISE(ABORT, 'comment receipts are immutable'); END;
CREATE TRIGGER comment_receipts_kept BEFORE DELETE ON comment_receipts
BEGIN SELECT RAISE(ABORT, 'comment receipts are immutable'); END;
CREATE TRIGGER logs_immutable BEFORE UPDATE ON logs
BEGIN SELECT RAISE(ABORT, 'log entries are immutable'); END;
`;
