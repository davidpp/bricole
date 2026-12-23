import {
  ActorId,
  ArtifactId,
  Grant,
  ListedArtifact,
  Revision,
  Role,
  WorkspaceRole,
} from "@bricole/protocol";
import { higherRole } from "../../domain/actions";
import {
  selectFirstSince,
  selectLastSeq,
  selectLatestUpdates,
  selectListingDelivery,
  selectUpdatesAfter,
} from "../storage/catalog-update-read";
import { selectGrants, selectRole, selectWorkspaceRole } from "../storage/grant-read";
import { selectHead } from "../storage/revision-read";
import type { Caller } from "../rpc";
import { liveVisit } from "./stored-link";

// The operations' storage boundary: every stored row is parsed by a protocol schema here before an
// operation trusts it. A row that fails to parse is corrupt storage, so it throws. Not an
// operation itself; every operation may import it.

const Since = ListedArtifact.shape.since;

/** The head revision: `published` is when it was published, a rollback included. */
export type Head = {
  readonly id: ArtifactId;
  readonly revision: Revision;
  readonly title: string;
  readonly published: string;
};

export function readHead(sql: SqlStorage): Head | undefined {
  const row = selectHead(sql);
  if (row === undefined) return undefined;
  const title = row["title"];
  if (typeof title !== "string") throw new Error("the head's title is not text");
  return {
    id: ArtifactId.parse(row["id"]),
    revision: Revision.parse(row["head"]),
    title,
    published: Since.parse(row["created_at"]),
  };
}

/**
 * The caller's role on this artifact now: what an actor holds, or the viewer role for a share-link
 * visit while it is live. A visit names no actor, so access for the workspace never widens it. Every artifact gate reads it here, so none can skip the
 * visit check, and nothing is cached across requests.
 */
export function roleOf(sql: SqlStorage, caller: Caller): Role | undefined {
  if ("visit" in caller)
    return liveVisit(sql, caller.visit, new Date().toISOString()) === undefined
      ? undefined
      : "viewer";
  return actorRole(sql, caller.actor);
}

/**
 * What an actor holds here: its own grant or the workspace's role, whichever gives more. For the
 * few reads keyed on an actor rather than a caller.
 */
export function actorRole(sql: SqlStorage, actor: ActorId): Role | undefined {
  const row = selectRole(sql, actor);
  return higherRole(row && Role.parse(row["role"]), workspaceRole(sql) ?? undefined);
}

/** What everyone signed in to the workspace holds here without a grant, or null for nothing. */
export function workspaceRole(sql: SqlStorage): WorkspaceRole | null {
  return WorkspaceRole.nullable().parse(selectWorkspaceRole(sql)?.["workspace_role"] ?? null);
}

/** When the actor joined this artifact, or undefined before its first grant. */
export function joinedAt(sql: SqlStorage, actor: ActorId): string | undefined {
  const row = selectFirstSince(sql, actor);
  return row && Since.parse(row["since"]);
}

/** A membership the listing index should hold, as of the artifact's update `seq`. */
export type MembershipUpdate = {
  readonly seq: number;
  readonly actor: ActorId;
  /** null for a removal: the directory keeps a tombstone at this `seq`. */
  readonly role: Role | null;
  readonly since: string;
};

function toSeq(value: SqlStorageValue | undefined, from = 1): number {
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= from) return value;
  throw new Error(`catalog update sequence ${String(value)} is not an integer from ${from}`);
}

function toUpdate(row: Record<string, SqlStorageValue>): MembershipUpdate {
  return {
    seq: toSeq(row["seq"]),
    actor: ActorId.parse(row["actor"]),
    role: Role.nullable().parse(row["role"]),
    since: Since.parse(row["since"]),
  };
}

/** The first `limit` updates after `afterSeq`, oldest first. */
export function updatesAfter(sql: SqlStorage, afterSeq: number, limit: number): MembershipUpdate[] {
  return selectUpdatesAfter(sql, afterSeq, limit).map(toUpdate);
}

/** Each actor's latest update: every membership as it stands now, oldest first. */
export function latestUpdates(sql: SqlStorage): MembershipUpdate[] {
  return selectLatestUpdates(sql).map(toUpdate);
}

/** The newest update's sequence number, 0 before any. */
export function lastSeq(sql: SqlStorage): number {
  return toSeq(selectLastSeq(sql)["seq"], 0);
}

/** How far the directory has acknowledged: zeros before its first delivery. */
export type ListingDelivery = {
  readonly seq: number;
  readonly revision: number;
  readonly propertiesVersion: number;
  /** The base move whose display row the directory holds, by its seq. */
  readonly served: number;
};

export function listingDelivery(sql: SqlStorage): ListingDelivery {
  const row = selectListingDelivery(sql);
  if (row === undefined) return { seq: 0, revision: 0, propertiesVersion: 0, served: 0 };
  const revision = row["revision"];
  if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0)
    throw new Error(`delivered revision ${String(revision)} is not a whole number`);
  return {
    seq: toSeq(row["seq"], 0),
    revision,
    propertiesVersion: toSeq(row["properties_version"], 0),
    served: toSeq(row["served"], 0),
  };
}

export function listGrants(sql: SqlStorage): Grant[] {
  return selectGrants(sql).map((row) => Grant.parse({ actor: row["actor"], role: row["role"] }));
}
