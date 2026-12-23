import type {
  Action,
  ArtifactId,
  Binding,
  Discovery,
  Result,
  Revision,
  Role,
  WorkspaceRole,
} from "@bricole/protocol";
import { decideArtifact } from "../../domain/gate";
import type { ShareLinkMode } from "../../domain/share-link";
import type { ObjectContext } from "../context";
import type { Caller, Denied } from "../rpc";
import { readHead, roleOf, workspaceRole } from "./stored";
import { readBaseServing } from "./stored-base";
import {
  headBindings,
  readHeadManifest,
  readHeadSkill,
  readRevisionManifest,
} from "./stored-bundles";
import { openLink } from "./stored-link";
import { readDiscoveredTools, type DiscoveredTools } from "./stored-discovery";
import { skillFileOf, type SkillFile } from "./stored-tools";
import type { Wire } from "./stored-wire";

/** What discovery needs, read in the same request as the grant. */
export type Discoverable = {
  readonly artifact: Discovery["artifact"];
  readonly role: Role;
  /** The caller's effective actions here. */
  readonly actions: ReadonlySet<Action>;
  /** What the head declares, which decides `requires` and the event stream. */
  readonly bindings: readonly Binding[];
  /**
   * Where the head sets mcp, the tools this caller may call, read in the same decision as its role
   * and the head's revision, so the three cannot disagree.
   */
  readonly tools?: Wire<DiscoveredTools>;
  /**
   * Whether anyone with the share link can open the artifact, and with a password: what a member
   * without grants.manage is told on the Share card. Never the secret.
   */
  readonly shareLinkMode: ShareLinkMode;
  /** What everyone signed in to the workspace holds here without a grant, for the Share card. */
  readonly workspaceRole: WorkspaceRole | null;
  /** The skill file the head's manifest names, its base's for an instance. */
  readonly skill?: SkillFile;
  /** For an instance once served, the base revision it serves now. */
  readonly base?: { readonly artifact: ArtifactId; readonly revision: Revision };
};

/**
 * `settle`, for the discover operation only, first moves a based head to the base revision it
 * should serve, so the tools it lists are the ones a call would run. Every other
 * caller reads what the instance holds without waiting.
 */
export type DiscoverInput = { readonly settle?: true };
export type DiscoverResult = Result<Discoverable, Denied>;

/**
 * The head, the caller's role and effective actions, what the head declares and the tools the
 * caller may call, read with the grant in one synchronous pass: discovery, the `/__bricole/context` an app's browser code reads, and the entry page's
 * check all decide from this one answer.
 */
export async function discover(
  context: ObjectContext,
  caller: Caller,
  _input: DiscoverInput,
): Promise<DiscoverResult> {
  const { sql } = context.storage;
  const head = readHead(sql);
  const role = roleOf(sql, caller);
  const bindings = headBindings(sql);
  const decision = decideArtifact("artifact.read", role, caller.credential, bindings);
  if (!decision.ok) return decision;
  if (head === undefined || role === undefined) return { ok: false, error: { error: "not-found" } };
  const tools =
    readHeadManifest(sql)?.mcp === true
      ? readDiscoveredTools(sql, head.revision, decision.value)
      : undefined;
  const skill = readHeadSkill(sql);
  const baseArtifact = readRevisionManifest(sql, head.revision)?.base?.artifact;
  const serving = baseArtifact === undefined ? undefined : readBaseServing(sql).serving;
  return {
    ok: true,
    value: {
      artifact: { id: head.id, title: head.title, revision: head.revision },
      role,
      actions: decision.value,
      bindings,
      shareLinkMode: shareLinkModeOf(sql),
      workspaceRole: workspaceRole(sql),
      ...(tools === undefined ? {} : { tools }),
      ...(skill === undefined ? {} : { skill: skillFileOf(skill) }),
      ...(baseArtifact === undefined || serving === undefined
        ? {}
        : { base: { artifact: baseArtifact, revision: serving } }),
    },
  };
}

function shareLinkModeOf(sql: SqlStorage): ShareLinkMode {
  const link = openLink(sql, new Date().toISOString());
  return link === undefined ? "private" : link.password === null ? "link" : "password";
}
