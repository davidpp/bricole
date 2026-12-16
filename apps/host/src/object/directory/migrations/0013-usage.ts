// Applied migration: its statements never change; its comments may. Append a new file to the list
// in migrate.ts instead.
// The host's usage. `usage` and `usage_gauges`
// hold each artifact's closed windows as the artifact delivered them, replaced on conflict: a
// closed window never changes, so a replay writes the same values. `host_usage` is the
// directory's own ledger, added to as it works: its `artifact` is `host`, or the artifact an
// invitation email was for. Both share the artifact ledger's counter columns.
export const usage = `
CREATE TABLE usage (
  artifact TEXT NOT NULL,
  window TEXT NOT NULL,
  subject TEXT NOT NULL,
  via TEXT NOT NULL,
  operation TEXT NOT NULL,
  requests INTEGER NOT NULL DEFAULT 0,
  bytes_in INTEGER NOT NULL DEFAULT 0,
  bytes_out INTEGER NOT NULL DEFAULT 0,
  tool_calls INTEGER NOT NULL DEFAULT 0,
  app_invocations INTEGER NOT NULL DEFAULT 0,
  rows_read INTEGER NOT NULL DEFAULT 0,
  rows_written INTEGER NOT NULL DEFAULT 0,
  live_messages INTEGER NOT NULL DEFAULT 0,
  emails INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (window, artifact, subject, via, operation)
) WITHOUT ROWID;

CREATE TABLE usage_gauges (
  artifact TEXT NOT NULL,
  window TEXT NOT NULL,
  meter TEXT NOT NULL,
  key TEXT NOT NULL,
  value INTEGER NOT NULL,
  PRIMARY KEY (window, artifact, meter, key)
) WITHOUT ROWID;

CREATE TABLE host_usage (
  artifact TEXT NOT NULL,
  window TEXT NOT NULL,
  subject TEXT NOT NULL,
  via TEXT NOT NULL,
  operation TEXT NOT NULL,
  requests INTEGER NOT NULL DEFAULT 0,
  bytes_in INTEGER NOT NULL DEFAULT 0,
  bytes_out INTEGER NOT NULL DEFAULT 0,
  tool_calls INTEGER NOT NULL DEFAULT 0,
  app_invocations INTEGER NOT NULL DEFAULT 0,
  rows_read INTEGER NOT NULL DEFAULT 0,
  rows_written INTEGER NOT NULL DEFAULT 0,
  live_messages INTEGER NOT NULL DEFAULT 0,
  emails INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (window, artifact, subject, via, operation)
) WITHOUT ROWID;
`;
