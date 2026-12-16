import type { ActorId, ConnectionId, Digest, ManifestFile, Revision } from "@bricole/protocol";

/** A revision as stored: `manifest` is the canonical JSON of every manifest field but files. */
export type RevisionRow = {
  readonly revision: Revision;
  readonly title: string;
  readonly author: ActorId;
  readonly via: ConnectionId | undefined;
  readonly manifest: string;
  readonly manifestDigest: Digest;
  readonly rollbackOf: Revision | undefined;
  readonly createdAt: string;
  readonly files: readonly ManifestFile[];
  /** The registry's JSON, for a revision that sets mcp. */
  readonly registry: string | undefined;
};

/** Writes one revision with its files and registry. The triggers keep all three as written. */
export function insertRevision(sql: SqlStorage, row: RevisionRow): void {
  sql.exec(
    `INSERT INTO revisions
       (revision, title, author, via, manifest, manifest_digest, rollback_of, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    row.revision,
    row.title,
    row.author,
    row.via ?? null,
    row.manifest,
    row.manifestDigest,
    row.rollbackOf ?? null,
    row.createdAt,
  );
  row.files.forEach((file, position) =>
    sql.exec(
      `INSERT INTO revision_files (revision, position, path, digest, size, type)
       VALUES (?, ?, ?, ?, ?, ?)`,
      row.revision,
      position,
      file.path,
      file.digest,
      file.size,
      file.type,
    ),
  );
  if (row.registry !== undefined)
    sql.exec(
      "INSERT INTO revision_tools (revision, registry) VALUES (?, ?)",
      row.revision,
      row.registry,
    );
}

/** The artifact's one row, written by create with revision 1 as its head. */
export function insertArtifact(
  sql: SqlStorage,
  artifact: {
    readonly id: string;
    readonly createdBy: ActorId;
    readonly requestKey: string | undefined;
    readonly createDigest: Digest;
    readonly createdAt: string;
  },
): void {
  sql.exec(
    `INSERT INTO artifact (singleton, id, head, created_by, request_key, create_digest, created_at)
     VALUES (1, ?, 1, ?, ?, ?, ?)`,
    artifact.id,
    artifact.createdBy,
    artifact.requestKey ?? null,
    artifact.createDigest,
    artifact.createdAt,
  );
}

/** Moves the head from `expected` to `next`; false when it was no longer `expected`. */
export function advanceHead(sql: SqlStorage, expected: Revision, next: Revision): boolean {
  return sql.exec("UPDATE artifact SET head = ? WHERE head = ?", next, expected).rowsWritten > 0;
}
