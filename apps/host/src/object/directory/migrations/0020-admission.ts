// Applied migration: its statements never change; its comments may. Append a new file to the list
// in migrate.ts instead.
// Who may ask for an email sign-in code. `admission` holds the host's one mode, invite unless an
// admin opens it, existing hosts included. `admitted` holds the entries: a lowercase address, or
// "@" and a domain; `added_by` is NULL for the operator. `access_links.email` is the address an
// email sign-in last proved for the link, so a person who has signed in by email keeps getting a
// code whatever the entries say. Each existing email link takes its actor's label, which the
// first sign-in set to the lowercased, proven address and nothing has changed since, but cut at 200
// UTF-16 units: a label of 200 characters or more may be a cut address, so it is not copied, and
// neither is one that is not an address. Such a person's link gets its address at their next sign-in,
// which an admin's entry lets through.
export const admission = `
CREATE TABLE admission (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  mode TEXT NOT NULL CHECK (mode IN ('invite', 'open'))
);
INSERT INTO admission (id, mode) VALUES (1, 'invite');
CREATE TABLE admitted (
  entry TEXT PRIMARY KEY,
  added_by TEXT,
  added_at TEXT NOT NULL
);
ALTER TABLE access_links ADD COLUMN email TEXT;
UPDATE access_links SET email = (SELECT lower(a.label) FROM actors a WHERE a.id = access_links.actor)
  WHERE issuer = 'urn:bricole:better-auth'
    AND actor IN (
      SELECT id FROM actors
      WHERE length(label) < 200
        AND length(label) - length(replace(label, '@', '')) = 1
        AND label NOT GLOB '*[ ' || char(9, 10, 13) || ']*'
        AND instr(label, '@') > 1
        AND substr(label, instr(label, '@') + 1) GLOB '?*.?*'
    );
CREATE INDEX access_links_email ON access_links (issuer, email);
`;
