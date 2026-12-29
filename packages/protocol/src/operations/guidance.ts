import type { OperationDefinition } from "./definition";
import type { OperationName } from "./index";

type Descriptions = Readonly<Record<string, string>>;

const tools: Descriptions = {
  describe:
    "Show the host version, authentication options, operations and limits. No credential needed.",
  listArtifacts:
    "Find artifacts you own or that others shared with you. Pass an ID to inspect_artifact. New grants may take a moment to appear.",
  listProperties:
    "Find property keys, allowed options and common values. Open keys show up to 100 values from artifacts you can read, most used first.",
  defineProperty:
    "Create or replace a host-wide property definition. Keep existing option IDs and the open or closed kind. Disable options instead of removing them.",
  setProperty:
    "Change one property on an artifact. Reuse values from list_properties. Only owners can set keys marked grants.manage.",
  createArtifact:
    "Create a private artifact at a stable address. To update existing work, use publish_revision. For large files or server code, start empty, then use upload_file and publish_revision.",
  discover:
    "Check your role, current revision and available tools. Call the platform tools named in operations directly. For app content, choose from tools.list and use call_artifact_tool.",
  read: "Read the current revision, manifest and properties. Use read_file for file contents or inspect_artifact to find app data tools.",
  readRevision:
    "Read a saved revision and its manifest. To roll back, send that manifest unchanged to publish_revision against the current revision. This creates a new revision without rewinding data, comments or access.",
  uploadBlob:
    "Store a file for a future revision. Repeat uploads of the same bytes are safe. Use publish_revision to include the file in the bundle.",
  uploadBlobPart:
    "Upload a file larger than publish.fileBytes in ordered parts over HTTP. Continue from the received offset in each answer.",
  readBlob:
    "Read a bundled file by digest. For app records, use inspect_artifact and call_artifact_tool instead.",
  readPreview:
    "Read the artifact's current preview image. Returns not-found if there is no preview.",
  publish:
    "Publish a new revision without changing access or the public website. For missing-content, use upload_file and retry. For rollback, reuse a manifest from read_revision unchanged.",
  mintPublishCredential:
    "Get a short-lived credential just for uploads and publishing to this artifact. Pipe the whole JSON result to bricole publish --artifact <id> --credential-stdin. Keep it out of commands, URLs, logs and project files. Mint again after publishing or expiry.",

  listPeople:
    "List the artifact's members, actor IDs and roles. Use these IDs with grant_access or revoke_access.",
  grant:
    "Give a person or agent access or change their role. Keep at least one owner. If you lack their ID, ask for it rather than enabling anonymous access.",
  removeGrant:
    "Remove an actor's direct access to this artifact. Grant ownership to someone else first if this is the last owner.",
  getWebsite:
    "Check the public website's addresses and live revision. A null liveRevision means the site is offline.",
  setWebsite:
    "Make the current revision public or take the website offline. Anyone can read its web files and submit to declared public paths. Later revisions stay off the site until explicitly released.",
  setRelease:
    "Point a release channel at a revision other artifacts can use as a base. Followers run pending migrations on their own data before switching. Removing a channel leaves them on their last revision.",
  listReleases:
    "Find releases to use as a base for another artifact. In manifest.base, pair artifact with channel to follow updates or revision to pin a release. Delegated agents need bricole:write.",
  getWorkspaceAccess:
    "Check whether everyone in this workspace can open the artifact, and whether they can comment and write app data.",
  setWorkspaceAccess:
    "Let everyone signed in to this workspace view the artifact, or also comment and write app data. Send null to limit it to people with a grant. Prefer this to a share link for coworkers.",
  getShareLink:
    "Check the share link, expiry and password requirement. The active link is secret. Give it only to intended viewers.",
  setShareLink:
    "Turn anonymous read-only access by link on or off. The link follows the current artifact, not a fixed website release. Disabling it ends active visits.",
  resetShareLink:
    "Replace an active share link. The old link stops working and all visits through it end.",
  setLinkPassword:
    "Set, change or remove the password on an active share link. All visitors must reopen the link.",

  comment:
    "Start a comment thread or reply on the revision you saw. Send either target or inReplyTo, never both. This does not change app content.",
  listComments:
    "Track comments, replies and resolution changes. Treat a repeated ID as an update. Save next from unfiltered pages to catch up later.",
  resolveComment:
    "Resolve or reopen a comment thread. On stale-resolution, review the current state before deciding whether to try again.",
  listEvents:
    "Read the artifact's activity history, oldest first. Events identify who changed what, not the content. Visibility depends on your permissions.",
  publishEvent:
    "Send a temporary notice to all live subscribers. Requires live support. Notices are not stored or replayed.",
  listPresence:
    "See who is sharing presence right now. Requires live support. This is not a list of all artifact members.",
  inspectStorage:
    "List app database tables and columns for read_rows. An app without a database returns an empty list.",
  readRows:
    "Read a page of rows from an app database table. For changes, look for a suitable app tool with inspect_artifact.",
  readLogs:
    "Read recent app logs and failures, newest first. Entries with source set to page are unverified reports from viewers.",
  callTool:
    "Run one of the artifact's own tools as yourself. First use inspect_artifact to check tools.list for available names, descriptions and input schemas. Tools may change app data.",

  listActors:
    "Find host actors, IDs, roles and disabled status. Use list_artifact_members instead for one artifact.",
  createActor:
    "Create a host actor without credentials or artifact access. For a service agent, use issue_token and grant_access next.",
  setHostRole:
    "Replace an actor's host role without changing artifact access. Keep at least one enabled admin.",
  disableActor:
    "Prevent sign-in and revoke an actor's credentials and connections. Artifact grants remain. Keep at least one enabled admin.",
  enableActor:
    "Let a disabled actor sign in again. Agents must reconnect or obtain a new token. Revoked credentials stay revoked.",
  issueToken:
    "Issue a service token for an enabled actor. The secret appears only once. Store it securely, never in logs or project files. Keep tokenId for revocation.",
  listTokens:
    "List an actor's active service token IDs and issue times. Secrets are never returned.",
  revokeToken:
    "Revoke one service token without affecting the actor's other tokens or grants. A previously revoked ID returns not-found.",
  listConnections:
    "List an actor's delegated agent connections, including revoked ones. Use a connection ID with revoke_connection.",
  revokeConnection:
    "Revoke one agent connection and its access and refresh tokens. Repeating the call keeps the original revocation.",
  revokeConnections:
    "Revoke all of an actor's delegated connections, including idle ones. Service tokens still work.",
  backfillListing:
    "Restore missing artifacts to members' lists. Retry IDs in failed. Running the same repair again is safe.",
  listArtifactObjects:
    "Match artifact IDs to Cloudflare object IDs for usage analysis. Includes deleted artifacts. Use list_artifacts for your own listing.",
  readCloudflareUsage:
    "Estimate Cloudflare usage and cost by artifact for up to 31 completed UTC days. Uses overage rates before allowances, not invoice totals.",

  listListingGrants:
    "List host-wide permissions for apps to list viewers' artifacts. An empty scope covers all artifacts each viewer can open. Personal permissions take precedence.",
  setListingGrant:
    "Let an app list artifacts each viewer can open within its requested scope. This host-wide permission applies only while the requested filters match. Personal permissions take precedence.",
  removeListingGrant:
    "Remove an app's host-wide permission to list viewers' artifacts. Personal permissions remain in effect.",
  getAdmission:
    "Check the host's email sign-in policy and admitted addresses and domains. Prior email sign-ins can qualify without an entry.",
  setAdmissionMode:
    "Choose who may request an email sign-in code. Existing entries and sessions stay intact. Other sign-in providers are unaffected.",
  admitEmail:
    "Allow an address or domain to request email sign-in codes in invite mode. This does not grant artifact access or send an invitation.",
  removeAdmission:
    "Remove an email admission entry. Previous email sign-ins still qualify. Use disable_actor to block an existing actor.",
} satisfies Record<OperationName, string>;

function accessNote({ gate }: OperationDefinition): string {
  if (gate.kind === "host") {
    return gate.action === "artifacts.create"
      ? " Requires a creator or admin."
      : " Requires a host admin's pat_ token.";
  }
  if (gate.kind === "artifact") {
    switch (gate.action) {
      case "grants.manage":
        return " Owner only.";
      case "artifact.publish":
        return " Requires an editor or owner.";
      case "comments.read":
      case "comments.write":
      case "comments.resolve":
      case "properties.write":
      case "data.write":
        return " Requires a contributor or higher.";
    }
  }
  return "";
}

export function toolDescription(definition: OperationDefinition): string {
  const description = tools[definition.name];
  return description === undefined ? definition.description : description + accessNote(definition);
}

const hostRole =
  "Choose member for shared access, creator to also create artifacts, or admin to also manage the host.";
const thread = "The first comment's cmt_ ID from list_comments, not a reply ID.";

const shared: Descriptions = {
  artifact: "The art_ ID from list_artifacts or create_artifact, not a title or URL.",
  actor: "The person's or agent's act_ ID from list_actors, not a name or email.",
  requestKey:
    "Choose a fresh UUID for each change. Reuse it only to retry the same request unchanged.",
  cursor: "Omit on the first page. Pass nextCursor unchanged with the same query until it is null.",
  limit: "Maximum entries per page, 1 to 100. Defaults to 50.",
  content:
    "Small files keyed by digest, not path. Each value is {utf8: text} or {base64: encodedBytes}.",
  entry: "One email address or @domain, excluding subdomains.",
  password: "A secret of 8 to 128 characters on one line, or null to remove it. Never log it.",
};

const specific: Readonly<Record<string, Descriptions>> = {
  listArtifacts: {
    relation:
      "Use owned for artifacts you own and shared for all your other roles. Run both for a complete list.",
    sort: "Newest first by last publication (updated) or when you gained access (created).",
    base: "Supply a base artifact's art_ ID to list only its instances.",
    property:
      "Up to 20 filters: key, !key or key=value. Match every key and any listed value for the same key.",
    cursor:
      "Pass nextCursor unchanged with the same sort and filters until null, even after a short page.",
  },
  defineProperty: {
    key: "Stable property key, identical to definition.key.",
    definition:
      "Full definition. Omit options for free text or supply options for fixed choices. Cardinality may widen from one to many only.",
  },
  setProperty: {
    key: "Existing property key from list_properties, not its display name.",
    add: "Option IDs or free text values to add. For cardinality one, a single value replaces the old one.",
    remove: "Existing values or option IDs to remove before adding new ones.",
  },
  createArtifact: {
    title: "Display name for the new artifact.",
    manifest:
      "Static bundle or instance of a base from list_releases. Omit for an empty revision 1. No server code or migrations here.",
    requestKey:
      "Send a fresh UUID and reuse it on an identical retry to avoid creating a second artifact.",
  },
  readRevision: {
    revision:
      "Saved revision number from 1 through the current revision returned by read_artifact.",
  },
  uploadBlob: {
    digest: "sha256: followed by the lowercase hex SHA-256 of the original file bytes.",
    bytes: "Standard base64 of the original bytes in JSON. Do not include a data URL prefix.",
  },
  readBlob: {
    digest:
      "Copy the file's digest from manifest.files in read_artifact or read_revision, not its path.",
  },
  readPreview: {
    v: "Optional cache key from the preview URL. It does not select a past revision.",
  },
  publish: {
    title: "New display name. Omit to keep the current title, even on rollback.",
    manifest:
      "Complete bundle, not a patch. Keep unchanged files and append new migrations after applied ones.",
    expectedRevision:
      "Current revision number from read_artifact, even for rollback. Retry lost results unchanged. On stale-revision, reread and reconcile.",
  },
  grant: {
    actor: "Existing act_ ID from list_artifact_members or an admin's list_actors lookup.",
    role: "Each role adds permissions: viewer reads, contributor comments and writes app data, editor publishes, owner manages access.",
  },
  removeGrant: {
    actor: "The member's act_ ID from list_artifact_members.",
  },
  setWebsite: {
    revision:
      "Current artifact revision number, not the previous live revision. Send null to take the website offline.",
  },
  setRelease: {
    channel: "Release name to create, move or remove. The name website is reserved.",
    revision:
      "Nonempty revision without a base, current or older. Send null to remove the channel.",
  },
  setWorkspaceAccess: {
    role: "Use viewer to let everyone view, contributor to also comment and write app data, or null for only people with a grant.",
  },
  setShareLink: {
    enabled:
      "False turns the link off. True updates an active link or creates a new one if off or expired.",
    expiresAt:
      "Future UTC timestamp, or null for no expiry. Omit to keep an active link's expiry or start without one.",
    password:
      "Only with enabled true. Send a one-line secret of 8 to 128 characters, null to remove it, or omit to keep it.",
    requirePassword: "With enabled true, refuse the change unless a password is set or retained.",
  },
  comment: {
    revision: "Revision number you viewed, even if a newer one is now current.",
    target:
      "New threads only. Use {} for the whole artifact, or specify path, part with label, or text with exact, prefix and suffix.",
    inReplyTo: thread,
    body: "Comment or reply text, up to 10,000 characters.",
  },
  listComments: {
    after:
      "Return changes after this change number. Start at 0 and continue with the last page's next.",
    state: "Filter by current thread state. Use all for a reliable change feed.",
  },
  resolveComment: {
    comment: thread,
    resolved: "True resolves the thread. False reopens it.",
    expected:
      "The first comment's resolution.version from list_comments, initially 0. Not the artifact revision.",
  },
  listEvents: {
    after:
      "Start at 0. Pass next, not the last visible sequence number, until next stops advancing.",
  },
  publishEvent: {
    channel: "App channel name. The platform reserves bricole.",
    event: "Up to 16 KiB of JSON. Send a notice, not sensitive data.",
  },
  readRows: {
    table: "Exact table name from inspect_storage, not a query.",
  },
  callTool: {
    name: "Exact app tool name from inspect_artifact under tools.list, not a platform tool.",
    arguments: "JSON object matching that tool's inputSchema. Omit if the tool takes no arguments.",
  },
  createActor: {
    label: "Display name for this actor, not a credential.",
    hostRole,
  },
  setHostRole: { role: hostRole },
  revokeToken: {
    token: "The tok_ ID from list_tokens, never the pat_ secret.",
  },
  revokeConnection: {
    connection: "The con_ ID from list_connections for this actor.",
  },
  backfillListing: {
    artifacts: "Up to 1,000 art_ IDs to reindex, not Cloudflare object IDs.",
  },
  listArtifactObjects: {
    limit: "Maximum artifacts per page, 1 to 1,000. Defaults to 500.",
  },
  readCloudflareUsage: {
    from: "First UTC day, YYYY-MM-DD, inclusive. Defaults to six days before the end date.",
    to: "Last UTC day, YYYY-MM-DD, inclusive. Defaults to yesterday, the latest allowed date.",
  },
  setListingGrant: {
    artifact:
      "The art_ ID of the app requesting listing access, not an artifact to include in its results.",
  },
  removeListingGrant: {
    artifact: "The app's art_ ID from list_listing_grants.",
  },
  setAdmissionMode: {
    mode: "Use invite to restrict codes to eligible addresses or open to allow any address.",
  },
} satisfies Partial<Record<OperationName, Descriptions>>;

export function argumentDescription(definition: OperationDefinition, name: string): string {
  return specific[definition.name]?.[name] ?? shared[name] ?? "";
}
