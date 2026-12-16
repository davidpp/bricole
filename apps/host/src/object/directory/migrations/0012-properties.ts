// Applied migration: its statements never change; its comments may. Append a new file to the list
// in migrate.ts instead.
export const properties = `
ALTER TABLE artifacts ADD COLUMN properties_version INTEGER NOT NULL DEFAULT 0;
CREATE TABLE property_definitions (key TEXT PRIMARY KEY, definition TEXT NOT NULL, updated_by TEXT, updated_at TEXT NOT NULL);
CREATE TABLE artifact_properties (artifact TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, folded TEXT NOT NULL, PRIMARY KEY(artifact,key,folded));
CREATE INDEX property_match ON artifact_properties(key,folded);
`;
