// Applied migration: its statements never change; its comments may. Append a new file to the list
// in migrate.ts instead.
// The last base move whose display row the directory holds, by
// its `base_moves` seq. A based head's preview and listing request follow the base revision it
// serves, which moves without a publish, so a move past this one makes the display row pending
// again. 0 before any: an instance that moved before this column re-sends its row once.
export const servedDelivery = `
ALTER TABLE listing_delivery ADD COLUMN served INTEGER NOT NULL DEFAULT 0;
`;
