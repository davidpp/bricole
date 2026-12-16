// Applied migration: its statements never change; its comments may. Append a new file to the list
// in migrate.ts instead.
// The base's preview image a based create recorded, for an instance whose
// own manifest names none. A create copies the base revision's preview file and nothing else, so a
// listing shows the instance's cover before its first serve copies the rest. Keyed by the instance
// revision that recorded it; its bytes are kept like a held base revision's files.
export const basePreviews = `
CREATE TABLE base_previews (
  revision INTEGER PRIMARY KEY REFERENCES revision_bases (revision),
  path TEXT NOT NULL,
  digest TEXT NOT NULL REFERENCES blobs (digest),
  size INTEGER NOT NULL CHECK (size >= 0),
  type TEXT NOT NULL
);

CREATE INDEX base_previews_digest ON base_previews (digest);
`;
