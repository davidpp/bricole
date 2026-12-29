// Applied migration: its statements never change; its comments may. Append a new file to the list
// in migrate.ts instead.
// How many bytes of an upload in parts have arrived, or NULL once the blob is whole and its digest
// checked. Every blob stored before this was whole.
export const partialBlobs = `
ALTER TABLE blobs ADD COLUMN received INTEGER CHECK (received >= 0 AND received <= size);
`;
