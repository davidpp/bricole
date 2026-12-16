// Applied migration: its statements never change; its comments may. Append a new file to the list
// in migrate.ts instead.
// The host's own OAuth client for its CLI, which the library names at random when it creates it.
// No row until the first `GET /oauth/cli`. While one request creates the client the row holds that
// request's lease and when it was taken; once recorded it holds the client's ID and nothing else
// changes it. A lease older than a minute is an interrupted creation, and the next request takes it.
export const cliClient = `
CREATE TABLE cli_client (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  lease TEXT,
  leased_at TEXT,
  client_id TEXT,
  recorded_at TEXT,
  CHECK (
    (client_id IS NULL AND recorded_at IS NULL AND lease IS NOT NULL AND leased_at IS NOT NULL)
    OR (client_id IS NOT NULL AND recorded_at IS NOT NULL AND lease IS NULL AND leased_at IS NULL)
  )
);
`;
