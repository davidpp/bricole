// Applied migration: its statements never change; its comments may. Append a new file to the list
// in migrate.ts instead.
// What minted each publish credential: the pat_ token by its tok_ ID, or
// the session by the digest its row is keyed by; a connection's mint already names the connection.
// Each use checks that source still stands, so a revoked token or an ended session ends the
// credentials it minted. A row from before this names a connection, which only an OAuth mint sets,
// or nothing: a token or a session minted it and nothing says which, so it goes. It would have
// lived at most 15 minutes, and the agent mints again.
export const publishCredentialSources = `
ALTER TABLE publish_credentials ADD COLUMN source_token TEXT;
ALTER TABLE publish_credentials ADD COLUMN source_session TEXT;
DELETE FROM publish_credentials WHERE connection IS NULL;
`;
