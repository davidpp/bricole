// Names every party agrees on: the host, the facet wrapper beside app code, the SDK inside app
// bundles and the shell. This module imports nothing, not even Zod, so the SDK and the wrapper can
// load it at runtime without carrying a validator into every app.

/** Time units in milliseconds. */
export const second = 1000;
export const minute = 60 * second;
export const hour = 60 * minute;
export const day = 24 * hour;

export const maxLabelChars = 200;
export const maxTitleChars = maxLabelChars;
export const maxEmailChars = 254;
export const eventBytes = 16 * 1024;
export const contextUnits = 32;
export const quoteUnits = 2000;
export const keepAliveGap = 15 * second;

/** The headers the host sets on a forwarded request, from the caller it authenticated. */
export const contextHeaders = {
  artifactId: "bricole-artifact-id",
  artifactRevision: "bricole-artifact-revision",
  /** Percent-encoded UTF-8. */
  artifactTitle: "bricole-artifact-title",
  viewerId: "bricole-viewer-id",
  viewerKind: "bricole-viewer-kind",
  /** Percent-encoded UTF-8. */
  viewerLabel: "bricole-viewer-label",
  viewerRole: "bricole-viewer-role",
  /** The caller's effective actions, space-separated. */
  viewerCan: "bricole-viewer-can",
  viaId: "bricole-via-id",
  /** Percent-encoded UTF-8. */
  viaLabel: "bricole-via-label",
} as const;

/** Every context header starts with this; the host drops any a client sent. */
export const contextHeaderPrefix = "bricole-";

/** The revision an answer from app code ran, over HTTP. */
export const revisionHeader = "Bricole-Revision";

/**
 * The Server-Timing metric naming the revision a document came from: the host sets
 * it on every answer from the head, after removing any the app sent, and the browser SDK reads it
 * from the document's navigation entry, the one response header a page can read about itself.
 */
export const revisionMetric = "bricole-revision";

/**
 * Cookie names app code may read and set. Every other cookie stays with the platform: the host
 * forwards only these and passes an app's Set-Cookie only for these, without Domain.
 * Only `__Host-`: a browser refuses that prefix with a Domain, so a page's own script cannot set one
 * that a sibling origin, a member's `art-` and a visitor's `view-` included, would receive.
 */
export const appCookiePrefixes = ["__Host-app_"] as const;

/** Paths under this prefix on an artifact's origin are answered by host code, never by the app. */
export const reservedPathPrefix = "__bricole/";

/** The event channel only the platform publishes on. */
export const platformChannel = "bricole";

/** How the host ends an event stream, and what each close tells the client to do. */
export const closeCodes = {
  /** The credential ended: authenticate again before reconnecting. */
  credentialEnded: 4401,
  /** The grant is gone: stop. */
  grantGone: 4403,
  /** The head no longer declares `live`: poll instead. */
  liveOff: 4410,
} as const;

/**
 * Ephemeral messages a subscriber sends on its stream for everyone else on the artifact,
 * as presence. A frame is `{"type": "presence", "data": <JSON>}` of at most `bytes` UTF-8 bytes;
 * each socket may send `perSecond` on average and `burst` at once. The holder drops any excess
 * and counts it. Others receive `{type: "presence", from, data}` on the platform's channel, and
 * `{type: "leave", from}` once a socket that sent has closed. The holder checks a socket's
 * credential again at most every `recheckMs`, not on each message. A socket that has sent nothing
 * for `expiryMs`, six of the SDK's 15 s keep-alives, is no longer listed as here.
 */
export const presenceLimits = {
  bytes: 2048,
  perSecond: 20,
  burst: 40,
  recheckMs: 30_000,
  expiryMs: 6 * keepAliveGap,
} as const;

/** What a delegated token may carry. */
export const scopeNames = ["bricole:read", "bricole:write", "bricole:share"] as const;

/** Keys the platform sets in MCP `_meta`. */
export const metaKeys = {
  status: "bricole/status",
  headers: "bricole/headers",
  revision: "bricole/revision",
  /** On an app tool: the action a caller needs to see and call it. */
  action: "bricole/action",
  /** On an app's read tool: other artifacts' pages may call it as their viewer. */
  pages: "bricole/pages",
} as const;

/**
 * The header the shell adds when it relays a tool call from the page of the artifact it names.
 * The host then takes only a session, and only a tool that set bricole/pages.
 */
export const fromArtifactHeader = "Bricole-From-Artifact";

/** The version of the shell channel's messages, exchanged in `hello`. */
export const channelVersion = 1;

/**
 * The page's error reports: the browser SDK sends at most `perLoad` per page load, each
 * cut to these lengths, and the host refuses anything longer. One report fits the log's 2 KiB entry.
 */
export const pageErrorLimits = {
  perLoad: 10,
  messageChars: 500,
  stackLines: 8,
  stackChars: 1000,
} as const;
