// Applied migration: its statements never change; its comments may. Append a new file to the list
// in migrate.ts instead.
// A page's uncaught errors in the artifact's log: `source` marks an entry a viewer's
// browser reported, and `revision` is the one that page was loaded from. Server entries keep both
// null.
export const pageLogs = `
ALTER TABLE logs ADD COLUMN source TEXT CHECK (source IN ('page'));
ALTER TABLE logs ADD COLUMN revision INTEGER CHECK (revision > 0);
`;
