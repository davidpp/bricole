// A null end preserves existing credentials. Refreshing or using an agent never moves a bounded
// end; only its person signing in again extends a connection.
export const agentExpiry = `
ALTER TABLE agent_tokens ADD COLUMN expires_at TEXT;
ALTER TABLE connections ADD COLUMN expires_at TEXT;
`;
