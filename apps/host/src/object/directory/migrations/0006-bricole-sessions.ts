// The Bricole cutover ends existing sessions and delegated grants. Keep connection history
// readable by both directory listings after the protocol switches to the new scope vocabulary.
export const bricoleSessions = `
DELETE FROM entry_tickets;
DELETE FROM artifact_sessions;
DELETE FROM sessions;
DELETE FROM publish_credentials;
UPDATE connections SET revoked_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE revoked_at IS NULL;
UPDATE connections SET scopes = replace(scopes, 'patente:', 'bricole:');
`;
