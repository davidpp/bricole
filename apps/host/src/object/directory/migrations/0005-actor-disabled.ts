// Applied migration: its statements never change; its comments may. Append a new file to the list
// in migrate.ts instead.
// A disabled actor: the operator's offboarding step. While disabled_at is set, no
// credential of the actor authenticates and no session, connection or token starts for it. NULL,
// as every existing row reads, is enabled. Actors are still never deleted. Clearing it is allowed:
// enabling restores sign-in only, since disabling revoked everything else.
export const actorDisabled = `
ALTER TABLE actors ADD COLUMN disabled_at TEXT;
`;
