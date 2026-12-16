// Applied migration: its statements never change; its comments may. Append a new file to the list
// in migrate.ts instead.
// The artifact's event log: one row per fact, numbered densely from 1, written in the
// transaction of the change it records and never changed or deleted, a deleted artifact's
// included. `credential` and `refs` are canonical JSON of the protocol's FactCredential and the
// fact type's refs: IDs, never content. A grant removal is attributed when it is reserved and
// recorded when the grant goes, which may be the alarm's work, so the reservation keeps who asked
// as the same JSON until then. Facts start at this migration; earlier history is not backfilled.
export const events = `
CREATE TABLE events (
  seq INTEGER PRIMARY KEY CHECK (seq >= 1),
  at TEXT NOT NULL,
  type TEXT NOT NULL,
  actor TEXT NOT NULL,
  via TEXT,
  credential TEXT NOT NULL,
  refs TEXT NOT NULL
);

-- Each fact takes the next number, so an INSERT OR REPLACE cannot overwrite one: SQLite's replace
-- deletes the old row without firing the delete trigger while recursive_triggers is off.
CREATE TRIGGER events_dense BEFORE INSERT ON events
WHEN NEW.seq IS NOT (SELECT coalesce(max(seq), 0) + 1 FROM events)
BEGIN SELECT RAISE(ABORT, 'events take the next sequence number'); END;
CREATE TRIGGER events_immutable BEFORE UPDATE ON events
BEGIN SELECT RAISE(ABORT, 'events are immutable'); END;
CREATE TRIGGER events_kept BEFORE DELETE ON events
BEGIN SELECT RAISE(ABORT, 'events are kept'); END;

ALTER TABLE grants ADD COLUMN removal_by TEXT;
`;
