import {
  ArtifactId,
  ListedArtifact,
  type ArtifactList,
  type ListingSort,
  type Result,
} from "@bricole/protocol";

/**
 * Where a row sits in a listing of `sort`: newest `at` first, ties broken by artifact ID, also
 * descending. `at` is the row's `since` for `created`, which a role change keeps, so such a row never
 * moves once listed; for `updated` it is the head's publish time, which a publish moves forward.
 */
export type Position = {
  readonly sort: ListingSort;
  readonly at: string;
  readonly artifact: ArtifactId;
};

const Time = ListedArtifact.shape.since;
const Skip = /^[1-9][0-9]*$/;

// The largest skip a legacy cursor could carry (50 reads of 202 candidates).
const maxSkip = 10_100;

// Marks an `updated` cursor. A `created` cursor keeps the original unprefixed form so existing
// cursors still decode.
const updatedTag = "u";

// `~` is unreserved in a URL and appears in neither an ISO time, an artifact ID nor a count, so the
// cursor needs no encoding and splits unambiguously. Clients treat it as opaque.
export function encodeCursor(after: Position): string {
  const position = `${after.at}~${after.artifact}`;
  return after.sort === "updated" ? `${updatedTag}~${position}` : position;
}

/** A cursor as issued: the sort it was issued for, and the position it resumes after, if any. */
export type Cursor = { readonly sort: ListingSort; readonly after: Position | undefined };

/**
 * The sort a cursor was issued for and the position it resumes after, or no position to start at
 * the newest row. Before the listing index, a page that read past many rows the caller could no longer open
 * issued `since~artifact~skip`, or `~~skip` when it had released nothing; the skip counted those
 * refused candidates. The directory's index holds none of them, so applying the skip would step over
 * rows the caller can open: such a cursor resumes after its position, or from the newest row, and
 * its skip is checked for form only. They are no longer issued but still accepted, as `created`
 * cursors, so a client holding one keeps paging.
 */
export function readCursor(raw: string): Result<Cursor, "malformed-cursor"> {
  const malformed = { ok: false, error: "malformed-cursor" } as const;
  const parts = raw.split("~");
  if (parts[0] === updatedTag) {
    if (parts.length !== 3) return malformed;
    const after = positionOf("updated", parts[1], parts[2]);
    return after === undefined ? malformed : { ok: true, value: { sort: "updated", after } };
  }
  const [since, artifact, skip, ...rest] = parts;
  if (rest.length > 0) return malformed;
  const count = skip === undefined ? 0 : Skip.test(skip) ? Number(skip) : NaN;
  if (!(count <= maxSkip)) return malformed;
  if (since === "" && artifact === "" && count > 0)
    return { ok: true, value: { sort: "created", after: undefined } };
  const after = positionOf("created", since, artifact);
  return after === undefined ? malformed : { ok: true, value: { sort: "created", after } };
}

/** `readCursor`'s position alone, for title search, which lists in `created` order. */
export function decodeCursor(raw: string): Result<Position | undefined, "malformed-cursor"> {
  const cursor = readCursor(raw);
  return cursor.ok ? { ok: true, value: cursor.value.after } : cursor;
}

function positionOf(
  sort: ListingSort,
  at: string | undefined,
  artifact: string | undefined,
): Position | undefined {
  const parsedAt = Time.safeParse(at);
  const parsedArtifact = ArtifactId.safeParse(artifact);
  return parsedAt.success && parsedArtifact.success
    ? { sort, at: parsedAt.data, artifact: parsedArtifact.data }
    : undefined;
}

/**
 * A page of `limit` rows of a listing in `sort` order, from a read of up to `limit + 1`: the extra
 * row only says another page follows, and the cursor names the page's last row, so it leads to an
 * empty page only when a row is removed in between. Title search lists in `created` order.
 */
export function toPage(
  rows: readonly ListedArtifact[],
  limit: number,
  sort: ListingSort = "created",
): ArtifactList {
  const artifacts = rows.slice(0, limit);
  const last = artifacts.at(-1);
  return {
    artifacts,
    nextCursor:
      rows.length > limit && last !== undefined
        ? encodeCursor({
            sort,
            at: sort === "updated" ? last.updated : last.since,
            artifact: last.id,
          })
        : null,
  };
}
