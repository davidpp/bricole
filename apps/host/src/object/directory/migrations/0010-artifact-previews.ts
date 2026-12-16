// Applied migration: its statements never change; its comments may. Append a new file to the list
// in migrate.ts instead.
// Artifact previews: the digest of the image the head names as its preview, or NULL.
// Rows delivered before it stay NULL until the artifact's next publish, or an admin's resend.
export const artifactPreviews = `ALTER TABLE artifacts ADD COLUMN preview TEXT;`;
