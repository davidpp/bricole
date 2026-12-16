// The singleton retains its original head, data and grants. A pending directory delivery is retried.
export const artifactDeletion = `
CREATE TABLE artifact_deletion (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  deleted_by TEXT NOT NULL, deleted_at TEXT NOT NULL,
  indexed INTEGER NOT NULL DEFAULT 0 CHECK (indexed IN (0, 1))
);
`;
