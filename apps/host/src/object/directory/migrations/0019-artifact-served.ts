// Applied migration: its statements never change; its comments may. Append a new file to the list
// in migrate.ts instead.
// Which base move of an instance's head its row reflects, the
// instance's `base_moves` seq. A follower's base revision moves under the same head revision, and
// with it the preview and listing request it serves, so the same revision with a later move
// replaces both. 0 for a row delivered before it, and for an artifact with no base.
export const artifactServed = `ALTER TABLE artifacts ADD COLUMN served INTEGER NOT NULL DEFAULT 0;`;
