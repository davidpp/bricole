// Applied migration: its statements never change; its comments may. Append a new file to the list
// in migrate.ts instead.
// `emails` is the directory's counter, kept at zero here so both ledgers share a row
// shape. usage_delivery is how far the directory has acknowledged this ledger: every hour window
// up to `hour` and every day window up to `day` (runtime.worker-days) has been delivered. A
// closed window never changes, so a watermark is enough; delivery replays are no-ops there.
export const usageDelivery = `
ALTER TABLE usage ADD COLUMN emails INTEGER NOT NULL DEFAULT 0;

CREATE TABLE usage_delivery (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  hour TEXT NOT NULL,
  day TEXT NOT NULL
);
`;
