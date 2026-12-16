// Applied migration: its statements never change; its comments may. Append a new file to the list
// in migrate.ts instead.
// Which pages may list their viewers' artifacts. `artifacts.listing` is the scope the
// head's manifest asks for, as its object delivered it: canonical JSON filters, NULL when it asks
// for none. A grant in `listing_grants` is one viewer's when `actor` is set and the whole host's
// when it is NULL; its `scope` is the canonical filters copied when it was granted, never the
// manifest's, so a later publish cannot widen it.
export const listingGrants = `
ALTER TABLE artifacts ADD COLUMN listing TEXT;
CREATE TABLE listing_grants (
  artifact TEXT NOT NULL,
  actor TEXT,
  scope TEXT NOT NULL,
  granted_by TEXT,
  granted_at TEXT NOT NULL
);
CREATE UNIQUE INDEX listing_grant_holder ON listing_grants (artifact, coalesce(actor, ''));
CREATE INDEX listing_grants_of ON listing_grants (actor);
`;
