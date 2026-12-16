export const invitations = `
CREATE TABLE invitations (
  id TEXT PRIMARY KEY NOT NULL,
  email TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL CHECK (role IN ('viewer', 'contributor')),
  invited_by TEXT NOT NULL,
  expires INTEGER NOT NULL,
  sent_at INTEGER NOT NULL
);

-- A previous owner's pending invitations must never revive if ownership is later restored.
CREATE TRIGGER invitations_owner_changed AFTER UPDATE OF role ON grants
WHEN OLD.role = 'owner' AND NEW.role <> 'owner'
BEGIN DELETE FROM invitations WHERE invited_by = OLD.actor; END;
CREATE TRIGGER invitations_owner_removed AFTER DELETE ON grants
BEGIN DELETE FROM invitations WHERE invited_by = OLD.actor; END;
`;
