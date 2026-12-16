// Applied migration: its statements never change; its comments may. Append a new file to the list
// in migrate.ts instead.
// The platform no longer meters its own use; cost comes from Cloudflare's analytics. This
// drops the host's rollup 0013 created, deliberately dropping its stored counts.
export const dropUsage = `
DROP TABLE usage;
DROP TABLE usage_gauges;
DROP TABLE host_usage;
`;
