// Applied migration: its statements never change; its comments may. Append a new file to the list
// in migrate.ts instead.
// An artifact's release channels, and an instance's base. On a base: where each channel
// points (`attribution` is who moved it last, as the event log records an actor) and every revision
// a channel has ever targeted, which is what may be a base. On an instance: the base each based
// revision recorded at publish, the base revision the head serves now, every move it made, the
// base revisions it holds a copy of (manifest, registry and files), and which stored blobs came
// only from a base, so a publish or a blob read never treats them as the instance's own.
export const bases = `
CREATE TABLE releases (
  channel TEXT PRIMARY KEY,
  revision INTEGER NOT NULL REFERENCES revisions (revision),
  moved_at TEXT NOT NULL,
  attribution TEXT NOT NULL
);

CREATE TABLE released_revisions (
  revision INTEGER PRIMARY KEY REFERENCES revisions (revision),
  first_released_at TEXT NOT NULL
);

CREATE TABLE revision_bases (
  revision INTEGER PRIMARY KEY REFERENCES revisions (revision),
  artifact TEXT NOT NULL,
  channel TEXT,
  base_revision INTEGER NOT NULL CHECK (base_revision >= 1)
);

CREATE TRIGGER revision_bases_fixed BEFORE UPDATE ON revision_bases
BEGIN SELECT RAISE(ABORT, 'a revision keeps the base it recorded'); END;
CREATE TRIGGER revision_bases_kept BEFORE DELETE ON revision_bases
BEGIN SELECT RAISE(ABORT, 'a revision keeps the base it recorded'); END;

CREATE TABLE base_revisions (
  artifact TEXT NOT NULL,
  base_revision INTEGER NOT NULL CHECK (base_revision >= 1),
  manifest TEXT NOT NULL,
  registry TEXT,
  copied_at TEXT NOT NULL,
  PRIMARY KEY (artifact, base_revision)
);

CREATE TABLE base_revision_files (
  artifact TEXT NOT NULL,
  base_revision INTEGER NOT NULL,
  position INTEGER NOT NULL CHECK (position >= 0),
  path TEXT NOT NULL,
  digest TEXT NOT NULL REFERENCES blobs (digest),
  size INTEGER NOT NULL CHECK (size >= 0),
  type TEXT NOT NULL,
  PRIMARY KEY (artifact, base_revision, path),
  FOREIGN KEY (artifact, base_revision) REFERENCES base_revisions (artifact, base_revision)
);

CREATE INDEX base_revision_files_digest ON base_revision_files (digest);

CREATE TABLE base_blobs (
  digest TEXT PRIMARY KEY REFERENCES blobs (digest)
);

CREATE TABLE base_moves (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  revision INTEGER NOT NULL REFERENCES revisions (revision),
  artifact TEXT NOT NULL,
  base_revision INTEGER NOT NULL CHECK (base_revision >= 1),
  cause TEXT NOT NULL CHECK (cause IN ('publish', 'release', 'create')),
  at TEXT NOT NULL
);

ALTER TABLE artifact ADD COLUMN base_serving INTEGER;
ALTER TABLE artifact ADD COLUMN base_pending TEXT;
`;
