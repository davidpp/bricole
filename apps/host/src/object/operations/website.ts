import { codePaths, Revision, type Result } from "@bricole/protocol";
import { decideArtifact } from "../../domain/gate";
import { assetPath, revisionTiming } from "../../domain/serve";
import { forwardHeaders, type Header } from "../../domain/forward";
import { publicWebsites } from "../../domain/public-websites";
import type { ObjectContext } from "../context";
import type { ActorCaller, Denied } from "../rpc";
import { fileResponse } from "./stored-file";
import {
  blobBody,
  readRevisionFile,
  readRevisionManifest,
  readStoredRevision,
} from "./stored-bundles";
import { runRefusal } from "./stored-admission";
import { codeOf, serveTarget } from "./stored-runtime";
import { roleOf } from "./stored";
import { attributionOf, recordFact } from "./stored-events";

type Website = { title: string; headRevision: Revision; liveRevision: Revision | null };
type WriteError =
  | Denied
  | { error: "websites-off" }
  | { error: "stale-revision"; currentRevision: Revision }
  | { error: "invalid-request"; message: string };

function website(sql: SqlStorage): Website | undefined {
  const row = sql
    .exec<{ title: string; head: number; website_revision: number | null }>(
      `SELECT r.title, a.head, a.website_revision FROM artifact a JOIN revisions r ON r.revision = a.head
     WHERE NOT EXISTS (SELECT 1 FROM artifact_deletion)`,
    )
    .next();
  return row.done
    ? undefined
    : {
        title: row.value.title,
        headRevision: Revision.parse(row.value.head),
        liveRevision: Revision.nullable().parse(row.value.website_revision),
      };
}

export function getWebsite(sql: SqlStorage, caller: ActorCaller): Result<Website, Denied> {
  const auth = decideArtifact("grants.manage", roleOf(sql, caller), caller.credential, []);
  if (!auth.ok) return auth;
  const value = website(sql);
  return value ? { ok: true, value } : { ok: false, error: { error: "not-found" } };
}

/**
 * Releases the head as the public website, or takes it offline with null, and records the fact in
 * the same transaction when the state changes. Asking for the state it is in changes
 * nothing and records nothing. An installation that allows no websites refuses every release but
 * still takes one offline, so an owner can keep it from returning when the policy changes.
 */
export function setWebsite(
  storage: DurableObjectStorage,
  caller: ActorCaller,
  revision: Revision | null,
  allowed: boolean,
): Result<Website, WriteError> {
  const { sql } = storage;
  return storage.transactionSync((): Result<Website, WriteError> => {
    const state = getWebsite(sql, caller);
    if (!state.ok) return state;
    const { headRevision, liveRevision } = state.value;
    if (revision !== null) {
      if (!allowed) return { ok: false, error: { error: "websites-off" } };
      if (headRevision !== revision)
        return { ok: false, error: { error: "stale-revision", currentRevision: headRevision } };
      if (!readRevisionManifest(sql, revision)?.entry)
        return {
          ok: false,
          error: {
            error: "invalid-request",
            message: "Publish a revision with an entry file before making it a website.",
          },
        };
    }
    if (revision === liveRevision) return { ok: true, value: state.value };
    sql.exec("UPDATE artifact SET website_revision = ?", revision);
    recordFact(
      sql,
      attributionOf(caller),
      revision === null
        ? { type: "website.offline", refs: {} }
        : { type: "website.released", refs: { revision } },
    );
    return { ok: true, value: { ...state.value, liveRevision: revision } };
  });
}

function empty(status: number) {
  return new Response(null, { status, headers: { "Cache-Control": "no-store" } });
}

async function publicPost(
  context: ObjectContext,
  request: Request,
  revision: Revision,
): Promise<Response> {
  const url = new URL(request.url);
  const { sql } = context.storage;
  const stored = readStoredRevision(sql, revision);
  if (!stored?.manifest.server?.publicPostPaths?.includes(url.pathname)) return empty(404);
  if (request.headers.get("Origin") !== url.origin) return empty(403);
  const code = codeOf(sql, stored, stored.manifest);
  if (!code.server) return empty(404);
  if ((await runRefusal(context)) !== undefined) return empty(503);
  const actorless = { artifact: { id: code.id, revision, title: code.title } };
  const target = await serveTarget(sql, { ...code, server: code.server }, actorless);
  // The private head can move independently. Immediately before dispatch, the runtime checks
  // that the owner still serves this revision and that deletion has not taken effect.
  const headers = new Headers(request.headers);
  headers.delete("Cookie");
  const forwarded = new Request(url, {
    method: "POST",
    body: request.body,
    redirect: "manual",
    headers: new Headers(forwardHeaders(headers, actorless, url.origin) as Header[]),
  });
  const served = await context.runtime.serve(
    { ...target, current: () => website(sql)?.liveRevision === revision },
    forwarded,
  );
  if (!served.ran) return empty(503);
  const answer = served.response;
  const outgoing = new Headers({
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  for (const name of ["Content-Type", "Content-Language", "Location", "Allow"]) {
    const value = answer.headers.get(name);
    if (value !== null) outgoing.set(name, value);
  }
  return new Response(answer.body, { status: answer.status, headers: outgoing });
}

export async function serveWebsite(context: ObjectContext, request: Request): Promise<Response> {
  // Every website address, aliases included, and every method ends here, so this one check covers them.
  if (publicWebsites(context.env.MANAGED_PUBLIC_WEBSITES) !== true) return empty(404);
  const { sql } = context.storage;
  const revision = website(sql)?.liveRevision;
  if (!revision || request.headers.get("Service-Worker") === "script") return empty(404);
  if (request.method === "POST") return publicPost(context, request, revision);
  if (request.method !== "GET" && request.method !== "HEAD") return empty(404);
  const manifest = readRevisionManifest(sql, revision);
  if (!manifest) return empty(404);
  const path = assetPath(new URL(request.url).pathname, manifest.entry);
  if (!path || codePaths(manifest).has(path)) return empty(404);
  const file = readRevisionFile(sql, revision, path);
  if (!file) return empty(404);
  return fileResponse(file, request, (start, end) => blobBody(sql, file.digest, start, end), {
    "Cache-Control": "no-cache, must-revalidate",
    "Server-Timing": revisionTiming(revision),
  });
}
