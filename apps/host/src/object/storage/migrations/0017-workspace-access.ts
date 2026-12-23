// Applied migration: its statements never change; its comments may. Append a new file to the list
// in migrate.ts instead.
// The role everyone signed in to the workspace holds here without a grant, or NULL for none. The
// check keeps publishing and sharing out of reach of a corrupt or mistaken write.
export const workspaceAccess = `
ALTER TABLE artifact ADD COLUMN workspace_role TEXT
  CHECK (workspace_role IN ('viewer', 'contributor'));
`;
