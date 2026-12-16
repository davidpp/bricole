// Applied migration: its statements never change; its comments may. Append a new file to the list
// in migrate.ts instead.
// What the artifact counts of its own use. One row
// per UTC hour and attribution key, one column per counter, so a counted call is one upsert.
// `subject` is an actor ID, `anonymous` or `host`; `via` a tok_ or con_ ID or empty; `operation`
// api:<op>, tool:<name>, origin:asset, origin:server, website or live. IDs only, never content. A
// new counter is an appended ADD COLUMN … DEFAULT 0. Gauges are sampled at most once per window;
// runtime.worker-days uses the UTC day as its window and the loader ID as its key.
export const usage = `
CREATE TABLE usage (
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
  PRIMARY KEY (window, subject, via, operation)
) WITHOUT ROWID;

CREATE TABLE usage_gauges (
  window TEXT NOT NULL,
  meter TEXT NOT NULL,
  key TEXT NOT NULL,
  value INTEGER NOT NULL,
  PRIMARY KEY (window, meter, key)
) WITHOUT ROWID;
`;
