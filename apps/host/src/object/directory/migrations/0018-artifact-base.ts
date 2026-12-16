// Applied migration: its statements never change; its comments may. Append a new file to the list
// in migrate.ts instead.
// The base each artifact's head names, as its object delivers it, which the listing
// can narrow by. NULL for an artifact running its own app. Rows delivered before it stay NULL until
// the artifact's next publish, or an admin's resend.
export const artifactBase = `ALTER TABLE artifacts ADD COLUMN base TEXT;`;
