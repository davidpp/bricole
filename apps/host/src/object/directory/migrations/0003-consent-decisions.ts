// Applied migration: its statements never change; its comments may. Append a new file to the list
// in migrate.ts instead.
// One decision per consent handle: the OAuth library consumes a handle with a KV
// read then a delete, so two answers sent at once could both pass it. The directory records the
// handle's digest in one transaction first, and only the answer that recorded it goes on. A handle
// lives ten minutes, so a row older than an hour can go.
export const consentDecisions = `
CREATE TABLE consent_decisions (
  digest TEXT PRIMARY KEY,
  decided_at TEXT NOT NULL
);

CREATE INDEX consent_decisions_age ON consent_decisions (decided_at);
`;
