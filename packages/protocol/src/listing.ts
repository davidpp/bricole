import { z } from "zod";
import { ActorId, ArtifactId, Revision, type Digest } from "./ids";
import { ArtifactProperties, PropertyFilter, maxPropertyFilters } from "./properties";
import { Role } from "./primitives";

// Which of the caller's artifacts to list: those it owns, or those shared with it in any other role.
export const Relation = z.enum(["owned", "shared"]);
export type Relation = z.infer<typeof Relation>;

export const listPageSize = { default: 50, max: 100 } as const;

// The listing's order: `updated`, newest head publish first, or `created`, newest `since` first.
export const ListingSort = z.enum(["updated", "created"]);
export type ListingSort = z.infer<typeof ListingSort>;

// GET /api/artifacts?relation=…&sort=…&cursor=…&limit=…, as the query string carries it. `cursor`
// is opaque: send back the nextCursor of the previous page unchanged, with the same `sort`.
// `base` narrows the listing to instances of that artifact.
export const ListArtifactsQuery = z.object({
  relation: Relation,
  sort: ListingSort.default("updated"),
  base: ArtifactId.optional(),
  property: z.array(PropertyFilter).max(maxPropertyFilters).optional(),
  cursor: z.string().min(1).max(200).optional(),
  limit: z.coerce.number().int().min(1).max(listPageSize.max).default(listPageSize.default),
});
export type ListArtifactsQuery = z.infer<typeof ListArtifactsQuery>;

// One artifact the caller can open today. `role` is the caller's current role; `owners` are its
// owners with their actor labels, shown to whoever the artifact is shared with. `since` is when the caller
// joined: creation for the owner, the first grant otherwise. A later role change keeps it.
// `updated` is when the head revision was published, a rollback included.
// `preview`, present only when the head names one, is the host-relative URL of its image,
// with the image's digest in it so a client may cache it forever. `base`, present only
// when the head is based, names its base artifact.
export const ListedArtifact = z.object({
  id: ArtifactId,
  title: z.string(),
  revision: Revision,
  role: Role,
  owners: z.array(z.object({ id: ActorId, label: z.string() })),
  since: z.iso.datetime(),
  updated: z.iso.datetime(),
  preview: z.string().optional(),
  base: z.object({ artifact: ArtifactId }).optional(),
  properties: ArtifactProperties,
});
export type ListedArtifact = z.infer<typeof ListedArtifact>;

/** Where the host serves the head's preview image: on the host origin, behind the grant check. */
export function previewPath(artifact: ArtifactId, digest: Digest): string {
  return `/api/artifacts/${artifact}/preview?v=${digest}`;
}

// With sort `updated`, newest `updated` first; with `created`, newest `since` first. Ties are broken
// by artifact ID. Follow nextCursor until it is null. A page is
// short only when it is the last one. There are no totals.
export const ArtifactList = z.object({
  artifacts: z.array(ListedArtifact),
  nextCursor: z.string().nullable(),
});
export type ArtifactList = z.infer<typeof ArtifactList>;

// POST /admin/listing/backfill, operator only. `artifacts` names the artifacts to re-send to the
// listing index, from the operator's own inventory: the host keeps no other list of them.
export const ListingBackfillRequest = z.object({
  artifacts: z.array(ArtifactId).min(1).max(1000),
});
export type ListingBackfillRequest = z.infer<typeof ListingBackfillRequest>;
