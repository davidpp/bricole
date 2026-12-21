// A null end preserves existing credentials. For a bounded grant the original end is
// stamped once, so refreshing or using an agent cannot move it.
export const agentExpiry = `
ALTER TABLE agent_tokens ADD COLUMN expires_at TEXT;
ALTER TABLE connections ADD COLUMN expires_at TEXT;
`;
