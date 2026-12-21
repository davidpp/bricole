import { properties } from "./migrations/0012-properties";
import { usage } from "./migrations/0013-usage";
import { listingGrants } from "./migrations/0014-listing-grants";
import { bootstrap } from "./migrations/0015-bootstrap";
import { artifactUpdated } from "./migrations/0016-artifact-updated";
import { dropUsage } from "./migrations/0017-drop-usage";
import { artifactBase } from "./migrations/0018-artifact-base";
import { artifactServed } from "./migrations/0019-artifact-served";
import { admission } from "./migrations/0020-admission";
import { cliClient } from "./migrations/0021-cli-client";
import { agentExpiry } from "./migrations/0022-agent-expiry";
import { applyMigrations } from "../sqlite-migrations";
import { directory } from "./migrations/0001-directory";
import { connections } from "./migrations/0002-connections";
import { consentDecisions } from "./migrations/0003-consent-decisions";
import { publishCredentials } from "./migrations/0004-publish-credentials";
import { actorDisabled } from "./migrations/0005-actor-disabled";
import { bricoleSessions } from "./migrations/0006-bricole-sessions";
import { publishCredentialSources } from "./migrations/0007-publish-credential-sources";
import { deletedArtifacts } from "./migrations/0008-deleted-artifacts";
import { hostRoles } from "./migrations/0009-host-roles";
import { artifactPreviews } from "./migrations/0010-artifact-previews";

import { sessionEmail } from "./migrations/0011-session-email";

// Append-only: version n is migrations[n - 1]. Never edit, reorder or remove an applied entry. 0001
// is the squashed schema, which replaced the R1 list before any deploy.
const migrations: readonly string[] = [
  directory,
  connections,
  consentDecisions,
  publishCredentials,
  actorDisabled,
  bricoleSessions,
  publishCredentialSources,
  deletedArtifacts,
  hostRoles,
  artifactPreviews,
  sessionEmail,
  properties,
  usage,
  listingGrants,
  bootstrap,
  artifactUpdated,
  dropUsage,
  artifactBase,
  artifactServed,
  admission,
  cliClient,
  agentExpiry,
];

/** Unlike an artifact object, the directory always exists, so it migrates whenever it starts. */
export function migrate(storage: DurableObjectStorage): void {
  applyMigrations(storage, migrations, "directory");
}
