// Applied migration: its statements never change; its comments may. Append a new file to the list
// in migrate.ts instead.
// When each artifact's head was published, as its object delivers it, which the listing
// can order by. A row delivered before it starts at the best floor the directory holds: its
// earliest owner's `since`, which is the artifact's creation, or its earliest member's once every
// owner row is tombstoned. The default stands only for a row with no membership at all. The
// artifact's next publish, or an admin's resend, sets the real time.
export const artifactUpdated = `
ALTER TABLE artifacts ADD COLUMN updated_at TEXT NOT NULL DEFAULT '1970-01-01T00:00:00.000Z';
UPDATE artifacts SET updated_at = coalesce(
  (SELECT min(since) FROM memberships WHERE artifact = artifacts.id AND role = 'owner'),
  (SELECT min(since) FROM memberships WHERE artifact = artifacts.id),
  updated_at);
`;
