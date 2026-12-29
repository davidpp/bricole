import type { Discovery } from "../discovery";
import * as properties from "./properties";
import * as website from "./website";
import * as releases from "./releases";
import * as shareLink from "./share-link";
import * as workspaceAccess from "./workspace-access";
import * as agents from "./agents";
import * as artifacts from "./artifacts";
import * as comments from "./comments";
import * as events from "./events";
import type { OperationDefinition } from "./definition";
export {
  Admission,
  AdmissionEntry,
  AdmissionMode,
  AdmitEmailRequest,
  ArtifactObjectEntry,
  ArtifactObjectsQuery,
  CreateActorBody,
  HostAdmission,
  HostUsage,
  HostUsageQuery,
  IssuedToken,
  ListingBackfillReport,
  ListingGrant,
  ObjectUseFigures,
  SetAdmissionModeRequest,
  SetHostRoleRequest,
  UsageProduct,
} from "./host";
export { HostAction, hostScopeFor } from "./host-actions";
export { LinkPassword, ShareLink } from "./share-link";
export { WorkspaceAccess } from "./workspace-access";
import * as host from "./host";
import * as people from "./people";

export type {
  AnswerOf,
  Gate,
  InputOf,
  Method,
  OperationDefinition,
  OperationInput,
  RefusalOf,
  Success,
  SuccessBody,
  SuccessHeader,
  SuccessOf,
} from "./definition";

/** Every platform operation, in the order discovery and the references list them. A closed list. */
export const operations = [
  agents.describe,
  agents.listArtifacts,
  properties.listProperties,
  properties.defineProperty,
  properties.setProperty,
  artifacts.createArtifact,
  agents.discover,
  artifacts.read,
  artifacts.readRevision,
  artifacts.uploadBlob,
  artifacts.uploadBlobPart,
  artifacts.readBlob,
  artifacts.readPreview,
  artifacts.publish,
  artifacts.mintPublishCredential,
  people.listPeople,
  people.grant,
  people.removeGrant,
  website.getWebsite,
  website.setWebsite,
  releases.setRelease,
  releases.listReleases,
  workspaceAccess.getWorkspaceAccess,
  workspaceAccess.setWorkspaceAccess,
  shareLink.getShareLink,
  shareLink.setShareLink,
  shareLink.resetShareLink,
  shareLink.setLinkPassword,
  comments.comment,
  comments.listComments,
  comments.resolveComment,
  events.listEvents,
  agents.publishEvent,
  agents.listPresence,
  agents.inspectStorage,
  agents.readRows,
  agents.readLogs,
  agents.callTool,
  host.listActors,
  host.createActor,
  host.setHostRole,
  host.disableActor,
  host.enableActor,
  host.issueToken,
  host.listTokens,
  host.revokeToken,
  host.listConnections,
  host.revokeConnection,
  host.revokeConnections,
  host.backfillListing,
  host.listArtifactObjects,
  host.readCloudflareUsage,
  host.listListingGrants,
  host.setListingGrant,
  host.removeListingGrant,
  host.getAdmission,
  host.setAdmissionMode,
  host.admitEmail,
  host.removeAdmission,
] as const satisfies readonly OperationDefinition[];

export type Operation = (typeof operations)[number];
export type OperationName = Operation["name"];
export type DefinitionOf<N extends OperationName> = Extract<Operation, { readonly name: N }>;

/** The definition named `name`. */
export function operation<N extends OperationName>(name: N): DefinitionOf<N> {
  const found = operations.find(
    (definition): definition is DefinitionOf<N> => definition.name === name,
  );
  if (found === undefined) throw new Error(`no operation ${name}`);
  return found;
}

/**
 * An agent already has each platform tool's schema. Keep only callable names from
 * this credential's discovery, but retain the application's own tools in full.
 */
export function compactDiscovery(discovery: Discovery) {
  return {
    ...discovery,
    operations: discovery.operations.flatMap(({ name }) => {
      const known = operations.find((definition) => definition.name === name);
      return known?.gate.kind === "artifact" && known.tool !== null ? [{ name: known.tool }] : [];
    }),
  };
}
