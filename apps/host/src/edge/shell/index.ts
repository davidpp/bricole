import {
  shareablePath,
  withViewPath,
  parseArtifactId,
  type ActorId,
  type ArtifactId,
  type ArtifactProperties,
  type Grant,
  type Member,
  type PropertyList,
} from "@bricole/protocol";
import { Hono, type Context } from "hono";
import { listSections } from "../catalog/list";
import type { ReadResult } from "../../object/operations/read";
import type { HostEnv } from "../env";
import { formatDuration } from "@bricole/protocol/limits";
import { limitsOf } from "../../domain/limits";
import { appsDomainOf, artifactOrigin, hostOrigin } from "../../domain/origins";
import { maxLinkMs } from "../../domain/share-link";
import { listedTools } from "../../object/operations/stored-tools";
import { decode } from "../../object/operations/stored-wire";
import { artifactObject } from "../dispatch";
import { discoverForPage } from "./settle";
import { authenticate, callerOf, type Authenticated } from "../identity/authenticate";
import { artifactResource, resourceOf } from "../oauth/resources";
import { csrfToken } from "../identity/csrf";
import { sessionActor } from "../identity/session";
import { directory } from "../identity/store";
import { namePeople } from "../people";
import { serveOperation } from "../http";
import { acceptsHtml, errorResponse } from "../respond";
import type { ListPeopleResult } from "../../object/operations/people";
import type { ListToolsResult } from "../../object/operations/tools";
import { renderArtifactPage, shellHeaders, type ArtifactTools } from "./artifact";
import type { ListingBar } from "./listing";
import type { ListingAccess } from "../../object/directory/listing-grants";
import { invitations } from "./invitations";
import { canSendEmail } from "../identity/provider";
import { website } from "./website";
import { openArtifact } from "../oauth/consent-artifact";
import type { ShareLinkCard, WorkspaceAccessCard } from "./share";
import { shareLinkOf, shareLinkSettings } from "./share-settings";
import { deletion } from "./deletion";
import { artifactSearch } from "./search";
import { settings, preferredView } from "./settings";
import { peoplePages } from "./people";
import { revisions } from "./revisions";
import { activity } from "./activity";
import { usagePages } from "./usage";
import { shellAssets } from "./assets";
import { renderConnectionsPage } from "./connections";
import { renderConsentErrorPage } from "./consent";
import { cursorParam, homeSort, renderHomePage } from "./home";
import { filterParam, parseFilters, type PropertiesCard } from "./properties";
import { isAdmin } from "./layout";
import { renderErrorPage, renderNotFoundPage, renderUnconfiguredPage } from "./notices";

/** The host's own pages: the home and the page at each artifact's stable URL. */
export const shell = new Hono<HostEnv>();
shell.route("/", website);
shell.route("/", shareLinkSettings);
shell.route("/", invitations);
shell.route("/", revisions);
shell.route("/", activity);
shell.route("/", usagePages);
shell.route("/", deletion);
shell.route("/", artifactSearch);
shell.route("/", settings);
shell.route("/", peoplePages);

/**
 * The home: the artifacts the signed-in actor can open, "Yours" then "Shared with you", each paged
 * by its own cursor parameter. Signed out, a browser goes to sign in and comes back here. The home
 * is for browsers; any other client is pointed at the API, whose listing returns the same rows.
 */
shell.get("/", async (c) => {
  const auth = await authenticate(c);
  if (!acceptsHtml(c.req.header("Accept"))) {
    if (auth === undefined)
      return errorResponse(
        "unauthenticated",
        "Send Authorization: Bearer pat_… with the agent token you were given. GET /api describes the API, and GET /api/artifacts?relation=owned or relation=shared lists the artifacts you can open.",
        { api: "/api" },
      );
    return c.redirect("/api", 303);
  }
  if (auth === undefined) {
    // A filtered or paged library link comes back to the same view after sign-in.
    const { pathname, search } = new URL(c.req.url);
    return c.redirect(`/auth/sign-in?next=${encodeURIComponent(pathname + search)}`, 303);
  }
  const { actor } = auth;
  const filters = parseFilters(c.req.queries("property") ?? []);
  const sort = homeSort(c.req.query("sort"));
  // A base that is not an artifact ID, the Filter form's empty "All artifacts" included, narrows nothing.
  const parsedBase = parseArtifactId(c.req.query("base") ?? "");
  const base = parsedBase.ok ? parsedBase.value : undefined;
  try {
    const property = filters.length === 0 ? undefined : filters.map(filterParam);
    const [[owned, shared], vocabulary, baseTitle] = await Promise.all([
      listSections(c.env, actor.id, [
        {
          relation: "owned",
          sort,
          limit: homePageSize,
          cursor: c.req.query(cursorParam.owned),
          property,
          base,
        },
        {
          relation: "shared",
          sort,
          limit: homePageSize,
          cursor: c.req.query(cursorParam.shared),
          property,
          base,
        },
      ]),
      homeVocabulary(c.env, actor.id),
      base === undefined
        ? undefined
        : appliedBaseTitle(
            async () => (await directory(c.env).consentArtifact(base, actor.id))?.title,
          ),
    ]);
    if (owned === undefined || shared === undefined) throw new Error("a home section is missing");
    // An actor that cannot create can never own anything, so an empty "Yours" would only be noise.
    // `listSections` keeps a cursor only when the actor has rows in that relation, so a paged link
    // someone else sent does not bring "Yours" back.
    const showOwned =
      actor.canCreate || owned.cursor !== undefined || owned.list.artifacts.length > 0;
    const compact = (c.req.query("view") ?? preferredView(c, actor.id)) === "list";
    const csrf =
      !compact && owned.list.artifacts.length > 0 && c.req.header("Authorization") === undefined
        ? await csrfToken(c)
        : undefined;
    c.header("Cache-Control", "private, no-store");
    return c.html(
      renderHomePage({
        deleted: c.req.query("deleted") === "1",
        compact,
        csrf,
        actorLabel: actor.label,
        admin: isAdmin(actor),
        assets: await shellAssets(c.env, c.req.url, "src/admin/library.ts"),
        owned: showOwned ? owned : undefined,
        shared,
        mcpUrl: new URL("/mcp", c.req.url).href,
        vocabulary,
        filters,
        sort,
        base,
        baseTitle,
      }),
    );
  } catch (error) {
    console.error("home page failed", error);
    return c.html(renderErrorPage({ actorLabel: actor.label, admin: isAdmin(actor) }), 500);
  }
});

/**
 * Connected agents: the signed-in person's live connections, each with a Disconnect
 * that posts to /connections/disconnect. Only a browser session reads it, as only one can revoke:
 * any `Authorization` header is refused, so no agent, `pat_` or delegated, can list connections.
 * Signed out, a browser goes to sign in and comes back here. The page is never framed, because its
 * buttons disconnect in one press.
 */
shell.get("/connections", async (c) => {
  if (c.req.header("Authorization") !== undefined) {
    const message =
      "Only a signed-in browser can see connected agents. A bearer credential, pat_ or delegated, cannot list connections.";
    if (!acceptsHtml(c.req.header("Accept"))) return errorResponse("forbidden", message);
    return c.html(
      renderConsentErrorPage({
        title: "Connected agents opens in a browser",
        body: [
          "Open this page in the browser you signed in with. An agent can’t list connections.",
        ],
      }),
      403,
      unframed,
    );
  }
  const signedIn = await sessionActor(c);
  if (signedIn === undefined) {
    if (!acceptsHtml(c.req.header("Accept")))
      return errorResponse(
        "unauthenticated",
        "Connected agents is a page for a signed-in browser. Sign in at /auth/sign-in and open /connections there.",
      );
    return c.redirect(`/auth/sign-in?next=${encodeURIComponent("/connections")}`, 303);
  }
  const { actor } = signedIn;
  try {
    const origin = new URL(c.req.url).origin;
    const store = directory(c.env);
    const [connections, cliClient] = await Promise.all([
      store.listConnections(actor.id),
      store.cliClient(),
    ]);
    const artifacts = new Set(
      connections.flatMap((connection) => {
        const resource = resourceOf(origin, connection.resource);
        return resource?.kind === "artifact" ? [resource.artifact] : [];
      }),
    );
    const titles = await artifactTitles([...artifacts], async (id) => {
      const open = await openArtifact(c.env, id, actor.id);
      return open?.artifact.title;
    });
    const page = renderConnectionsPage({
      assets: await shellAssets(c.env, c.req.url, "src/admin/library.ts"),
      actorLabel: actor.label,
      admin: isAdmin(actor),
      origin,
      csrf: (await csrfToken(c)) ?? "",
      connections,
      titles,
      temporary: c.env.MANAGED_GOOGLE_HOST === true,
      idle: formatDuration(limitsOf(c.env).lifetimes.oauthRefreshIdleSeconds),
      cliClient,
    });
    return c.html(page, 200, unframed);
  } catch {
    // A fixed reason, never the exception or the actor.
    console.error("connections page failed", { reason: "directory" });
    return c.html(
      renderErrorPage({ actorLabel: actor.label, admin: isAdmin(actor) }),
      500,
      unframed,
    );
  }
});

/**
 * How many artifacts Connected agents names, in the order the connections list them. Each name is
 * one directory call and the list itself is unbounded, so past this the rows show the artifact's
 * address instead; the page and its Disconnect forms do not depend on any name.
 */
export const namedArtifactLimit = 20;

/**
 * The titles Connected agents shows: an artifact's title while the person holds a role there, null
 * once they hold none (the lookup answers undefined). A lookup that throws, and every artifact past
 * the limit, is left out of the map, so its row shows its address and the page still renders. A
 * failure is logged once with a fixed reason, never the error, which may name an actor or artifact.
 */
export async function artifactTitles(
  artifacts: readonly ArtifactId[],
  lookup: (artifact: ArtifactId) => Promise<string | undefined>,
): Promise<Map<ArtifactId, string | null>> {
  const named = artifacts.slice(0, namedArtifactLimit);
  const settled = await Promise.allSettled(named.map((artifact) => lookup(artifact)));
  const titles = new Map<ArtifactId, string | null>();
  let failed = false;
  settled.forEach((outcome, index) => {
    const artifact = named[index];
    if (artifact === undefined) return;
    if (outcome.status === "rejected") failed = true;
    else titles.set(artifact, outcome.value ?? null);
  });
  if (failed) console.error("connections page: artifact names unavailable", { reason: "rpc" });
  return titles;
}

const unframed = { "Content-Security-Policy": "frame-ancestors 'none'", "X-Frame-Options": "DENY" };

// Shorter than the API's default page, so an owner with many artifacts still reaches "Shared with
// you" after a screenful or two.
const homePageSize = 20;

/** Where a client that has only the artifact URL finds the artifact's JSON and its operations. */
const links = (id: ArtifactId) =>
  `</api/artifacts/${id}>; rel="alternate"; type="application/json", </api/artifacts/${id}/operations>; rel="service-desc"`;

/**
 * The artifact's stable URL: discovery for a client that does not ask for HTML, the shell's page
 * for a browser. Signed out, a browser goes to sign in and an agent gets a 401
 * that says how to authenticate. Every answer for a well-formed ID carries the Link header.
 */
shell.get("/a/:artifactId", async (c) => {
  const id = parseArtifactId(c.req.param("artifactId"));
  const auth = await authenticate(c);
  const paths = c.req.queries("path") ?? [];
  const path = paths[0] ?? "/";
  let response: Response;
  if (!acceptsHtml(c.req.header("Accept"))) {
    const operations = id.ok ? `/api/artifacts/${id.value}/operations` : undefined;
    response =
      auth === undefined
        ? errorResponse(
            "unauthenticated",
            "This is a private Bricole artifact. Send Authorization: Bearer pat_… with the agent token you were given and GET this URL again. GET /api describes the API. Without a token, ask the person who shared this link for one.",
            operations === undefined ? { api: "/api" } : { api: "/api", operations },
          )
        : await serveOperation(c, "discover", { artifact: c.req.param("artifactId") });
  } else if (paths.length > 1 || !shareablePath(path)) {
    response = c.html(
      renderConsentErrorPage({
        title: "Invalid view link",
        body: ["Ask the sender for a new link to this view."],
      }),
      400,
      shellHeaders,
    );
  } else if (auth === undefined) {
    const next = id.ok ? withViewPath(`/a/${id.value}`, path) : "/api";
    return c.redirect(`/auth/sign-in?next=${encodeURIComponent(next)}`, 303);
  } else if (!id.ok) {
    return c.html(
      renderNotFoundPage({ actorLabel: auth.actor.label, admin: isAdmin(auth.actor) }),
      404,
    );
  } else {
    response = await shellPage(c, id.value, auth, path);
    for (const [name, value] of Object.entries(shellHeaders)) response.headers.set(name, value);
  }
  if (id.ok) response.headers.set("Link", links(id.value));
  return response;
});

/**
 * The shell around one artifact for a signed-in browser, decided by the artifact object with the
 * caller's grant: no grant reads as no artifact. A host without APPS_DOMAIN says it is misconfigured.
 */
async function shellPage(
  c: Context<HostEnv>,
  id: ArtifactId,
  auth: Authenticated,
  path: string,
): Promise<Response> {
  const actorLabel = auth.actor.label;
  const admin = isAdmin(auth.actor);
  const appsDomain = appsDomainOf(c.env.APPS_DOMAIN);
  try {
    const object = artifactObject(c.env, id);
    const caller = callerOf(auth);
    // An instance first moves to the base revision it should serve, as the frame's request would, so
    // the base this page names is the one its frame runs, when that settles in time.
    const { found, settled } = await discoverForPage((input) => object.discover(caller, input), id);
    if (!found.ok) return c.html(renderNotFoundPage({ actorLabel, admin }), 404);
    if (appsDomain === undefined) {
      console.error("APPS_DOMAIN is not set, so no artifact origin can be framed");
      return c.html(renderUnconfiguredPage({ actorLabel, admin }), 503);
    }
    const { artifact, actions } = found.value;
    const grants = actions.has("people.list")
      ? await accessGrants(id, () => object.listPeople(caller, {}))
      : undefined;
    if (grants === "refused") return c.html(renderNotFoundPage({ actorLabel, admin }), 404);
    const people =
      grants === undefined ? undefined : await accessPeople(id, () => namePeople(c.env, grants));
    const protocol = new URL(c.req.url).protocol;
    // Discovery's tool list carries names and inputs only; the card also shows each tool's title,
    // action and output, which tools/list's own read has. Asked only when the head declares mcp.
    const mcp =
      found.value.tools === undefined
        ? undefined
        : await connectTools(id, mcpServer(protocol, appsDomain, c.env.HOST_DOMAIN, id), () =>
            object.listTools(caller, {}),
          );
    if (mcp === "refused") return c.html(renderNotFoundPage({ actorLabel, admin }), 404);
    // Only a browser session can allow or stop a listing, so only its page asks.
    const session = auth.presented === "session";
    const [csrf, assets, vocabulary, values, access] = await Promise.all([
      csrfToken(c),
      shellAssets(c.env, c.req.url),
      homeVocabulary(c.env, auth.actor.id),
      artifactValues(id, () => object.read(caller, {})),
      session
        ? listingAccessOf(id, () =>
            directory(c.env).listingAccess({ artifact: id, actor: auth.actor.id }),
          )
        : undefined,
    ]);
    // The share link's controls, for an owner's session that can post them back.
    const link =
      session && csrf !== undefined && actions.has("grants.manage")
        ? await shareLinkOf(c.env, auth, new URL(c.req.url), id)
        : undefined;
    // A member who may not change the link is told only whether it opens the artifact.
    const shareLink: ShareLinkCard | undefined =
      link !== undefined && csrf !== undefined
        ? {
            manage: true,
            artifact: id,
            link,
            csrf,
            maxLinkMs: maxLinkMs(limitsOf(c.env).lifetimes),
          }
        : actions.has("grants.manage")
          ? undefined
          : { manage: false, access: found.value.shareLinkMode };
    const role = found.value.workspaceRole;
    const workspace: WorkspaceAccessCard | undefined = !actions.has("grants.manage")
      ? { manage: false, role }
      : session && csrf !== undefined
        ? { manage: true, artifact: id, role, csrf }
        : undefined;
    // Only someone with a grant can allow a listing, so workspace access alone is not asked.
    const ungranted = grants?.some((grant) => grant.actor === auth.actor.id) === false;
    const listing: ListingBar | undefined =
      access === undefined || csrf === undefined || ungranted
        ? undefined
        : { artifact: id, access, csrf };
    if (values === "refused") return c.html(renderNotFoundPage({ actorLabel, admin }), 404);
    const properties: PropertiesCard | undefined =
      vocabulary === undefined || values === undefined
        ? undefined
        : {
            vocabulary,
            values,
            canWrite: actions.has("properties.write"),
            canManage: actions.has("grants.manage"),
          };
    return c.html(
      renderArtifactPage({
        id,
        path,
        artifactUrl: new URL(`/a/${id}`, hostOrigin(protocol, appsDomain, c.env.HOST_DOMAIN)).href,
        title: artifact.title,
        revision: artifact.revision,
        ...(!settled || found.value.base === undefined ? {} : { base: found.value.base.revision }),
        actor: auth.actor,
        actions,
        people,
        appOrigin: artifactOrigin(protocol, appsDomain, id, c.env.APPS_LABEL_SUFFIX),
        mcp,
        csrfToken: csrf,
        canInvite:
          auth.presented === "session" &&
          found.value.role === "owner" &&
          (await canSendEmail(c.env)),
        canDelete: auth.presented === "session" && found.value.role === "owner",
        assets,
        properties,
        listing,
        shareLink,
        workspace,
        presence: actions.has("people.list") && found.value.bindings.includes("live"),
      }),
    );
  } catch (error) {
    console.error("artifact page failed", error);
    return c.html(renderErrorPage({ actorLabel, admin }), 500);
  }
}

/**
 * Whether the page asks to list the viewer's artifacts and what they allowed. A read that fails
 * costs only the band and the More row: the page still frames, and its list() is refused by the
 * host, which decides on its own read.
 */
export async function listingAccessOf(
  id: ArtifactId,
  read: () => Promise<ListingAccess>,
): Promise<ListingAccess | undefined> {
  try {
    return await read();
  } catch {
    // A fixed reason and the id, never the exception.
    console.error("artifact page: listing access unavailable", {
      artifact: id,
      reason: "directory",
    });
    return undefined;
  }
}

/**
 * The applied base's title for the library's filter. The base's own row is not an instance, so the
 * lookup is a read that answers only while the actor holds a role on it; anyone else sees its ID,
 * which the URL already holds. A lookup that throws costs only the title: the filter shows the ID,
 * logged with a fixed reason, never the error, which may name an actor or artifact.
 */
export async function appliedBaseTitle(
  lookup: () => Promise<string | undefined>,
): Promise<string | undefined> {
  try {
    return await lookup();
  } catch {
    console.error("home: base title unavailable", { reason: "directory" });
    return undefined;
  }
}

/**
 * The host's property keys and each open key's values in use, from artifacts `actor` can read. A
 * read that fails costs only the filter and the card: the page still lists and frames.
 */
async function homeVocabulary(env: Env, actor: ActorId): Promise<PropertyList | undefined> {
  try {
    return await directory(env).listProperties(actor);
  } catch {
    // A fixed reason, never the exception.
    console.error("property vocabulary unavailable", { reason: "directory" });
    return undefined;
  }
}

/**
 * The artifact's values, from the object's read. A refusal means the grant went since discovery,
 * so the page answers as for no grant; a failed read, or a head not there yet, costs only the card.
 */
export async function artifactValues(
  id: ArtifactId,
  read: () => Promise<ReadResult>,
): Promise<ArtifactProperties | "refused" | undefined> {
  let result: ReadResult;
  try {
    result = await read();
  } catch {
    console.error("artifact page: properties unavailable", { artifact: id, reason: "rpc" });
    return undefined;
  }
  if (result.ok) return result.value.properties;
  return result.error.error === "not-found" ? undefined : "refused";
}

/**
 * The artifact's own MCP server as the connect card names it: spelled as the resource an OAuth
 * token for this artifact is bound to, on the host's origin, never the app's.
 */
export function mcpServer(
  protocol: string,
  appsDomain: string,
  hostDomain: string | undefined,
  id: ArtifactId,
): string {
  return artifactResource(hostOrigin(protocol, appsDomain, hostDomain), id);
}

/**
 * The Access card's grants, from the object's people read. Every role may list people, so a refusal
 * means the caller's grant went between discovery and this read, and the page answers as for no
 * grant. A read that fails costs only the card, as the connect card's does.
 */
export async function accessGrants(
  id: ArtifactId,
  list: () => Promise<ListPeopleResult>,
): Promise<readonly Grant[] | "refused" | undefined> {
  let result: ListPeopleResult;
  try {
    result = await list();
  } catch {
    // A fixed reason and the id, never the exception, as for the tool list below.
    console.error("artifact page: people list unavailable", { artifact: id, reason: "rpc" });
    return undefined;
  }
  return result.ok ? result.value : "refused";
}

/**
 * The Access card's people, the grants named by the directory. A grant whose actor the directory
 * cannot name is corrupt state, which `namePeople` refuses loudly for every other caller; here it
 * costs only the card, as a failed people read does.
 */
export async function accessPeople(
  id: ArtifactId,
  name: () => Promise<Member[]>,
): Promise<Member[] | undefined> {
  try {
    return await name();
  } catch {
    // A fixed reason and the id, never the exception: namePeople's names the missing actor.
    console.error("artifact page: people names unavailable", { artifact: id, reason: "directory" });
    return undefined;
  }
}

/**
 * The connect card's tools, from the object's tools/list read. A refusal means the caller's grant
 * went between discovery and this read, so the page answers as for no grant. A read that fails or
 * does not decode costs only the card: the tool list is optional chrome around a page the caller
 * may still see.
 */
export async function connectTools(
  id: ArtifactId,
  server: string,
  list: () => Promise<ListToolsResult>,
): Promise<ArtifactTools | "refused" | undefined> {
  let result: ListToolsResult;
  try {
    result = await list();
  } catch {
    toolListUnavailable(id, "rpc");
    return undefined;
  }
  if (!result.ok) return "refused";
  try {
    return { server, ...decode(listedTools, result.value) };
  } catch {
    toolListUnavailable(id, "decode");
    return undefined;
  }
}

// A fixed reason and the id, never the exception: an RPC error can carry arbitrary text, and a
// parse error can quote the stored list it could not read.
function toolListUnavailable(id: ArtifactId, reason: "rpc" | "decode"): void {
  console.error("artifact page: tool list unavailable", { artifact: id, reason });
}
