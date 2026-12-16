// Applied migration: its statements never change; its comments may. Append a new file to the list
// in migrate.ts instead.
// A delivery is bounded by rows, so a busy hour can go over several. `partial` is
// the JSON key [window, subject, via, operation] of the last row delivered of an hour that is not
// yet whole, or NULL; `hour` stays the last hour delivered whole.
export const usageCursor = `ALTER TABLE usage_delivery ADD COLUMN partial TEXT;`;
