import {
  operation,
  type AnswerOf,
  type DefinitionOf,
  type ErrorBody,
  type Issue,
  type OperationDefinition,
  type OperationName,
  type Result,
  type Revision,
} from "@bricole/protocol";
import type { Authenticated } from "../identity/authenticate";
import { organizationRefusal } from "../identity/organization-policy";
import { callTool } from "./call-tool";
import { comment } from "./comment";
import { createArtifact } from "./create-artifact";
import { describe } from "./describe";
import { discover } from "./discover";
import { listProperties, defineProperty, setProperty } from "./properties";
import { getWebsite, setWebsite } from "./website";
import { listReleases, setRelease } from "./releases";
import { getWorkspaceAccess, setWorkspaceAccess } from "./workspace-access";
import { getShareLink, resetShareLink, setLinkPassword, setShareLink } from "./share-link";
import { createActor, disableActor, enableActor, listActors, setHostRole } from "./host-actors";
import {
  issueToken,
  listConnections,
  listTokens,
  revokeConnection,
  revokeConnections,
  revokeToken,
} from "./host-credentials";
import { listArtifactObjects } from "./host-artifact-objects";
import { readCloudflareUsage } from "./host-usage";
import { backfillListing } from "./host-listing";
import { listListingGrants, removeListingGrant, setListingGrant } from "./host-listing-grants";
import { admitEmail, getAdmission, removeAdmission, setAdmissionMode } from "./host-admission";
import { grant } from "./grant";
import type { Call, Handler, Operator } from "./handler";
import { inspectStorage } from "./inspect-storage";
import { listArtifacts } from "./list-artifacts";
import { listComments } from "./list-comments";
import { listEvents } from "./list-events";
import { listPeople } from "./list-people";
import { mintPublishCredential } from "./mint-publish-credential";
import { publish } from "./publish";
import { listPresence } from "./list-presence";
import { publishEvent } from "./publish-event";
import { readBlob } from "./read-blob";
import { readLogs } from "./read-logs";
import { readPreview } from "./read-preview";
import { readRevision } from "./read-revision";
import { readRows } from "./read-rows";
import { read } from "./read";
import { removeGrant } from "./remove-grant";
import { resolveComment } from "./resolve-comment";
import { uploadBlob } from "./upload-blob";
import { uploadBlobPart } from "./upload-blob-part";

/** One handler per definition: a definition without one fails the typecheck. */
export const handlers: { readonly [N in OperationName]: Handler<N> } = {
  describe,
  listArtifacts,
  listProperties,
  defineProperty,
  setProperty,
  createArtifact,
  discover,
  read,
  readRevision,
  uploadBlob,
  uploadBlobPart,
  readBlob,
  readPreview,
  publish,
  mintPublishCredential,
  listPeople,
  grant,
  removeGrant,
  getWebsite,
  setWebsite,
  setRelease,
  listReleases,
  getWorkspaceAccess,
  setWorkspaceAccess,
  getShareLink,
  setShareLink,
  resetShareLink,
  setLinkPassword,
  comment,
  listComments,
  resolveComment,
  listEvents,
  publishEvent,
  listPresence,
  inspectStorage,
  readRows,
  readLogs,
  callTool,
  listActors,
  createActor,
  setHostRole,
  disableActor,
  enableActor,
  issueToken,
  listTokens,
  revokeToken,
  listConnections,
  revokeConnection,
  revokeConnections,
  backfillListing,
  listArtifactObjects,
  readCloudflareUsage,
  listListingGrants,
  setListingGrant,
  removeListingGrant,
  getAdmission,
  setAdmissionMode,
  admitEmail,
  removeAdmission,
};

/** Any operation's answer, as the transports render it. */
export type Answer = AnswerOf<OperationDefinition>;

/** A call's inputs as a transport received them, before the definition's schemas parse them. */
export type RawInput = {
  readonly path: Readonly<Record<string, unknown>>;
  readonly query: Readonly<Record<string, unknown>>;
  /** Parsed JSON, raw bytes, or undefined when nothing arrived. */
  readonly body: unknown;
  /** The revision If-Match or expectedRevision named, undefined when the call named none. */
  readonly expected: Revision | undefined;
};

type ParsedInput = {
  readonly path: unknown;
  readonly query: unknown;
  readonly body: unknown;
  readonly expected: Revision | undefined;
};

type Refused = ErrorBody<"invalid-request" | "precondition-required">;

type Parser = {
  safeParse(input: unknown):
    | { success: true; data: unknown }
    | {
        success: false;
        error: { issues: readonly { path: readonly PropertyKey[]; message: string }[] };
      };
};

/**
 * Parses each part with its schema. Path, query and body fields share one namespace, as they do
 * as MCP arguments, so an issue's path names the field the caller sent, such as
 * `manifest.bindings`.
 */
function parseInput(definition: OperationDefinition, raw: RawInput): Result<ParsedInput, Refused> {
  const issues: Issue[] = [];
  const parse = (schema: Parser | undefined, value: unknown, part: string): unknown => {
    if (schema === undefined) return undefined;
    // Nothing sent is no fields; a JSON null is sent, and the schema refuses it.
    const parsed = schema.safeParse(value === undefined ? {} : value);
    if (parsed.success) return parsed.data;
    for (const issue of parsed.error.issues)
      issues.push({ path: issue.path.map(String).join(".") || part, message: issue.message });
    return undefined;
  };
  const { input } = definition;
  const path = parse(input.path, raw.path, "path");
  const query = parse(input.query, raw.query, "query");
  let body: unknown;
  if (input.body === "bytes") {
    if (raw.body instanceof Uint8Array) body = raw.body;
    else issues.push({ path: "bytes", message: "send the file's bytes" });
  } else body = parse(input.body, raw.body, "body");
  if (issues.length > 0) {
    const where = issues.map((issue) => `${issue.path}: ${issue.message}`).join("; ");
    return {
      ok: false,
      error: { error: "invalid-request", message: `The request is not valid. ${where}.`, issues },
    };
  }
  if (input.precondition === "revision" && raw.expected === undefined)
    return {
      ok: false,
      error: {
        error: "precondition-required",
        message:
          'This needs the revision you read: If-Match: "r<n>" over HTTP, or expectedRevision over MCP. Read the artifact and send back its revision.',
      },
    };
  return { ok: true, value: { path, query, body, expected: raw.expected } };
}

/**
 * What a call carries besides its inputs. `auth` is undefined only for a public gate, and the
 * operator only for a host gate, which /admin/* alone calls with it.
 */
export type CallContext = Omit<Call<OperationName>, "input" | "auth"> & {
  readonly auth: Authenticated | Operator | undefined;
};

/**
 * Parses a call's inputs with operation `name`'s schemas and runs its handler: the one path both
 * transports take, so HTTP and MCP answer alike.
 */
export async function invoke<N extends OperationName>(
  name: N,
  context: CallContext,
  raw: RawInput,
): Promise<Answer> {
  const owned = organizationRefusal(context.env, name);
  if (owned !== undefined) return owned;
  const definition: DefinitionOf<N> = operation(name);
  const parsed = parseInput(definition, raw);
  if (!parsed.ok) return { ok: false, error: parsed.error };
  const handler: Handler<N> = handlers[name];
  // The schemas of definition `name` have just parsed these inputs, and the transport has
  // authenticated every call whose gate is not public, so this is a call of `name`.
  const call = { ...context, input: parsed.value } as unknown as Call<N>;
  const answer: AnswerOf<DefinitionOf<N>> = await handler(call);
  return answer;
}
