// Applied migration: its statements never change; its comments may. Append a new file to the list
// in migrate.ts instead.
// The first-admin claim: one row once the host has had an admin, after which the
// setup code claims nothing. `claimed_by` names the actor who claimed with the code, NULL when an
// admin came another way. A host that already has an admin, enabled or not, is closed from the
// start, so pew and app never open /setup.
export const bootstrap = `
CREATE TABLE bootstrap (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  claimed_by TEXT,
  claimed_at TEXT NOT NULL
);
INSERT INTO bootstrap (id, claimed_by, claimed_at)
  SELECT 1, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  WHERE EXISTS (SELECT 1 FROM actors WHERE host_role = 'admin');
`;
