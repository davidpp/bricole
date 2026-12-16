import { foldProperty, parsePropertyFilter } from "@bricole/protocol";
import type { ActorId, ArtifactId, ListingSort, Relation } from "@bricole/protocol";
import type { Position } from "../../domain/catalog";

// Rows come back as SQLite holds them, `{id, title, revision, preview, base, role, owners, since, updated}` with `owners`
// a JSON array of `{id, label}`, in the order they became owners; decode.ts parses them.

// What each sort orders by, newest first; ties are broken by artifact ID, also descending.
const orderBy: Record<ListingSort, string> = { created: "m.since", updated: "d.updated_at" };

/**
 * Binds actor, relation or literal title fragment, optional position, then limit.
 * A membership is listed only with its artifact's row, which delivery writes in the same
 * transaction as the artifact's first membership. Its owners are its current owner memberships.
 */
export function listingQuery(
  afterPosition: boolean,
  search = false,
  filters = "",
  sort: ListingSort = "created",
): string {
  const at = orderBy[sort];
  return `SELECT m.artifact AS id, d.title, d.revision, d.preview, d.base, m.role, m.since,
      d.updated_at AS updated,
      (SELECT json_group_array(json_object('id', o.id, 'label', o.label)) FROM (
        SELECT a.id, a.label FROM memberships w JOIN actors a ON a.id = w.actor
        WHERE w.artifact = m.artifact AND w.role = 'owner' ORDER BY w.seq, w.actor) o) AS owners,
      (SELECT json_group_object(key,json(vals)) FROM (SELECT key,json_group_array(value ORDER BY rowid) AS vals FROM artifact_properties WHERE artifact=m.artifact GROUP BY key)) AS properties
    FROM memberships m
    JOIN artifacts d ON d.id = m.artifact
    WHERE m.actor = ? AND ${search ? "m.role IS NOT NULL AND instr(lower(d.title), lower(?)) > 0" : "m.relation = ?"}
    ${filters}
    ${afterPosition ? `AND (${at}, m.artifact) < (?, ?)` : ""}
    ORDER BY ${at} DESC, m.artifact DESC LIMIT ?`;
}

/**
 * What a page may list: only rows matching every filter of the scope it was allowed,
 * besides the call's own, and never the page's own artifact.
 */
export type PageListing = { readonly scope: readonly string[]; readonly exclude: ArtifactId };

/** A call's own narrowing: its property filters, and only instances of one base. */
export type ListingFilter = {
  readonly property?: readonly string[] | undefined;
  readonly base?: ArtifactId | undefined;
};

/**
 * Up to `limit` of the actor’s matching rows in `sort` order, after `after` when given. `after`
 * must be a position of the same sort.
 */
export function selectListing(
  sql: SqlStorage,
  actor: ActorId,
  scope: Relation | { title: string },
  sort: ListingSort,
  after: Position | undefined,
  limit: number,
  filter: ListingFilter = {},
  page?: PageListing,
): Record<string, SqlStorageValue>[] {
  const match = typeof scope === "string" ? scope : scope.title;
  // Each list's clauses are their own EXISTS terms, so the page's scope and the call's filters are
  // ANDed: a call can only narrow its grant, even naming another value of a key the grant names.
  const own = propertyFilters(filter.property ?? []);
  const granted = propertyFilters(page?.scope ?? []);
  const clauses = [
    own.clauses,
    granted.clauses,
    filter.base ? "AND d.base = ?" : "",
    page ? "AND m.artifact != ?" : "",
  ].join(" ");
  const args = [
    ...own.args,
    ...granted.args,
    ...(filter.base ? [filter.base] : []),
    ...(page ? [page.exclude] : []),
  ];
  if (after !== undefined && after.sort !== sort)
    throw new Error(`a ${after.sort} position cannot page a ${sort} listing`);
  const query = listingQuery(after !== undefined, typeof scope !== "string", clauses, sort);
  return sql
    .exec(query, actor, match, ...args, ...(after ? [after.at, after.artifact] : []), limit)
    .toArray();
}

/** `{role}` of the actor's row on the artifact, NULL when removed, or undefined without a row. */
export function selectMembership(
  sql: SqlStorage,
  actor: ActorId,
  artifact: ArtifactId,
): Record<string, SqlStorageValue> | undefined {
  const row = sql
    .exec("SELECT role FROM memberships WHERE actor = ? AND artifact = ?", actor, artifact)
    .next();
  return row.done ? undefined : row.value;
}

export function propertyFilters(property: readonly string[]) {
  const grouped = new Map<string, string[]>();
  const clauses: string[] = [],
    args: string[] = [];
  for (const filter of property) {
    const parsed = parsePropertyFilter(filter);
    if (!parsed) throw new Error("Invalid property filter");
    if (parsed.match !== "value") {
      clauses.push(
        `AND ${parsed.match === "missing" ? "NOT " : ""}EXISTS (SELECT 1 FROM artifact_properties p WHERE p.artifact=m.artifact AND p.key=?)`,
      );
      args.push(parsed.key);
    } else {
      const values = grouped.get(parsed.key) ?? [];
      values.push(foldProperty(parsed.value));
      grouped.set(parsed.key, values);
    }
  }
  for (const [key, values] of grouped) {
    clauses.push(
      `AND EXISTS (SELECT 1 FROM artifact_properties p WHERE p.artifact=m.artifact AND p.key=? AND p.folded IN (${values.map(() => "?").join(",")}))`,
    );
    args.push(key, ...values);
  }
  return { clauses: clauses.join(" "), args };
}
