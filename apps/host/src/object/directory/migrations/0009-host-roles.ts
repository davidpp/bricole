// Applied migration: its statements never change; its comments may. Append a new file to the list
// in migrate.ts instead.
// Host roles: each actor's role on the host itself, member, creator or admin, takes
// the place of the can_create flag. Every actor that could create is a creator, so nobody gains or
// loses anything; nobody is an admin until the operator names one. can_create goes with it, so no
// second column can disagree with the role.
export const hostRoles = `
ALTER TABLE actors ADD COLUMN host_role TEXT NOT NULL DEFAULT 'member'
  CHECK (host_role IN ('member', 'creator', 'admin'));
UPDATE actors SET host_role = 'creator' WHERE can_create = 1;
ALTER TABLE actors DROP COLUMN can_create;
`;
