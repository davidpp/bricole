import { properties } from "./migrations/0007-properties";
import { applyMigrations } from "../sqlite-migrations";
import { artifact } from "./migrations/0001-artifact";
import { pageLogs } from "./migrations/0002-page-logs";

import { artifactDeletion } from "./migrations/0003-artifact-deletion";
import { events } from "./migrations/0005-events";
import { invitations } from "./migrations/0006-invitations";
import { usage } from "./migrations/0008-usage";
import { usageDelivery } from "./migrations/0009-usage-delivery";
import { usageCursor } from "./migrations/0010-usage-cursor";
import { dropUsage } from "./migrations/0011-drop-usage";
import { shareLink } from "./migrations/0012-share-link";
import { bases } from "./migrations/0013-bases";
import { baseMigrations } from "./migrations/0014-base-migrations";
import { basePreviews } from "./migrations/0015-base-previews";
import { servedDelivery } from "./migrations/0016-served-delivery";
import { workspaceAccess } from "./migrations/0017-workspace-access";
import { partialBlobs } from "./migrations/0018-partial-blobs";

// Append-only: version n is migrations[n - 1]. Never edit, reorder or remove an applied entry. 0001
// is the squashed schema, which replaced the R1 list before any deploy.
export const migrations: readonly string[] = [
  artifact,
  pageLogs,
  artifactDeletion,
  "ALTER TABLE artifact ADD COLUMN website_revision INTEGER REFERENCES revisions (revision)",
  events,
  invitations,
  properties,
  usage,
  usageDelivery,
  usageCursor,
  dropUsage,
  shareLink,
  bases,
  baseMigrations,
  basePreviews,
  servedDelivery,
  workspaceAccess,
  partialBlobs,
];

/**
 * Whether create has ever run here. An object addressed for an artifact that does not exist must
 * not write, so the schema is only laid down by create.
 */
export function hasSchema(sql: SqlStorage): boolean {
  return (
    sql
      .exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'")
      .toArray().length > 0
  );
}

/** Applies the artifact's pending migrations. */
export function migrate(storage: DurableObjectStorage): void {
  applyMigrations(storage, migrations, "storage");
}
