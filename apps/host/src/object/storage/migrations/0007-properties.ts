// Applied migration: its statements never change; its comments may. Append a new file to the list
// in migrate.ts instead.
export const properties = `
ALTER TABLE artifact ADD COLUMN properties_version INTEGER NOT NULL DEFAULT 0;
ALTER TABLE listing_delivery ADD COLUMN properties_version INTEGER NOT NULL DEFAULT 0;
CREATE TABLE properties (key TEXT NOT NULL, value TEXT NOT NULL, position INTEGER NOT NULL, PRIMARY KEY(key, value));
`;
