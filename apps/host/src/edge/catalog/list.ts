import {
  canonicalListingScope,
  type ActorId,
  type ArtifactId,
  type ArtifactList,
  type ListArtifactsQuery,
  type ListingSort,
  type Relation,
  type Result,
} from "@bricole/protocol";
import { readCursor, toPage, type Position } from "../../domain/catalog";
import type { ListingRead, ListingRows } from "../../object/directory/rpc";
import type { ActorCaller } from "../../object/rpc";
import { artifactObject } from "../dispatch";
import { directory } from "../identity/store";

// A listing is one call to the directory's listing index, which the artifacts feed from their
// outboxes: it answers rows already titled, with their owners named, for the
// memberships the actor holds now. Removals are deny-first: the row leaves the index before the
// grant change commits, so a row the actor can no longer open is never listed. A new share can take
// a moment to appear.

type Read = {
  readonly relation: Relation;
  readonly sort: ListingSort;
  readonly property?: string[] | undefined;
  /** Only instances of this base. */
  readonly base?: ArtifactId | undefined;
  readonly after: Position | undefined;
  readonly limit: number;
};

/**
 * The canonical scope `artifact`'s head asks to list within as it serves now, from the artifact
 * itself, or null when it asks for none. Undefined when it does not exist,
 * or `caller` may not read it. Without a caller, for a host-wide grant listing.grant has gated.
 */
export async function servedScope(
  env: Env,
  artifact: ArtifactId,
  caller?: ActorCaller,
): Promise<string[] | null | undefined> {
  const object = artifactObject(env, artifact);
  const asked = await (caller === undefined ? object.listingAsked() : object.readListing(caller));
  if (asked === undefined || !asked.ok) return undefined;
  const listing = asked.value.listing;
  return listing === undefined ? null : canonicalListingScope(listing.property ?? []);
}

/** The directory's reads for `reads`: one row past each page says whether another follows. */
function readsOf(reads: readonly Read[]): ListingRead[] {
  return reads.map(({ relation, sort, after, limit, property, base }) => ({
    relation,
    sort,
    after,
    count: limit + 1,
    ...(property ? { property } : {}),
    ...(base ? { base } : {}),
  }));
}

async function read(env: Env, actor: ActorId, reads: readonly Read[]): Promise<ListingRows[]> {
  const answered = await directory(env).listArtifacts(actor, readsOf(reads));
  if (answered.length !== reads.length) throw new Error("the directory skipped a listing read");
  return answered;
}

/**
 * One page of the artifacts `actor` can open in `relation`, in the query's sort. A cursor issued for
 * another sort is "sort-mismatch". For the page of `from`, only what a grant allows that page to
 * list, refused as "not-allowed" without one.
 */
export async function listArtifacts(
  env: Env,
  actor: ActorId,
  query: ListArtifactsQuery,
  from?: { readonly artifact: ArtifactId; readonly caller: ActorCaller },
): Promise<Result<ArtifactList, "malformed-cursor" | "sort-mismatch" | "not-allowed">> {
  const cursor = query.cursor === undefined ? undefined : readCursor(query.cursor);
  if (cursor !== undefined && !cursor.ok) return cursor;
  if (cursor !== undefined && cursor.value.sort !== query.sort)
    return { ok: false, error: "sort-mismatch" };
  const wanted: Read = {
    relation: query.relation,
    sort: query.sort,
    after: cursor?.value.after,
    limit: query.limit,
    property: query.property,
    base: query.base,
  };
  let rows: ListingRows | undefined;
  if (from === undefined) [rows] = await read(env, actor, [wanted]);
  else {
    // The page's own head says what it asks for now; the directory refuses while its copy differs.
    const served = await servedScope(env, from.artifact, from.caller);
    if (served === undefined) return { ok: false, error: "not-allowed" };
    const page = await directory(env).listForPage(actor, from.artifact, readsOf([wanted]), served);
    if (!page.ok) return { ok: false, error: "not-allowed" };
    [rows] = page.value;
  }
  if (rows === undefined) throw new Error("the directory skipped a listing read");
  return { ok: true, value: toPage(rows.rows, query.limit, query.sort) };
}

/** A home section: one page of a relation, and the cursor that page was read from. */
export type Section = { readonly list: ArtifactList; readonly cursor?: string };

export type SectionRequest = {
  readonly relation: Relation;
  /** The listing's order, `updated` when left out. */
  readonly sort?: ListingSort | undefined;
  readonly limit: number;
  readonly cursor: string | undefined;
  /** `list_artifacts`'s `property` filters, each `key`, `!key` or `key=value`. */
  readonly property?: string[] | undefined;
  /** `list_artifacts`'s `base`: only instances of this artifact. */
  readonly base?: ArtifactId | undefined;
};

/**
 * One page of each requested relation, all in one directory call, for the home. A cursor is only
 * checked for form, then read as a position in this actor's own listing, so a bookmarked page or
 * one copied from someone else's home still lists only rows this actor can open. A malformed cursor,
 * or one issued for another sort, shows the section from its newest, and so does a cursor when the
 * actor has no rows in that relation at all: only the first page says why it is empty.
 */
export async function listSections(
  env: Env,
  actor: ActorId,
  requests: readonly SectionRequest[],
): Promise<Section[]> {
  const sorts = requests.map(({ sort }) => sort ?? "updated");
  const starts = requests.map(({ cursor }, i) => {
    if (cursor === undefined || cursor === "") return undefined;
    const issued = readCursor(cursor);
    // A legacy skip cursor that starts at the newest row is the first page itself.
    return issued.ok && issued.value.after !== undefined && issued.value.sort === sorts[i]
      ? { cursor, after: issued.value.after }
      : undefined;
  });
  const pages = await read(
    env,
    actor,
    requests.map(({ relation, limit, property, base }, i) => ({
      relation,
      sort: sorts[i] ?? "updated",
      after: starts[i]?.after,
      limit,
      property,
      base,
    })),
  );
  return requests.map(({ limit }, i): Section => {
    const page = pages[i];
    if (page === undefined) throw new Error("the directory skipped a listing read");
    const start = starts[i];
    const list = toPage(page.rows, limit, sorts[i]);
    // Without any row in the relation, a page from a cursor is the same empty list as the first.
    return start !== undefined && page.holdsAny ? { list, cursor: start.cursor } : { list };
  });
}
