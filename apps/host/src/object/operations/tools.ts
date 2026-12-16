import type { Result } from "@bricole/protocol";
import { decideArtifact } from "../../domain/gate";
import type { ObjectContext } from "../context";
import type { ActorCaller, Denied } from "../rpc";
import { roleOf } from "./stored";
import { readBlobBytes, readHeadSkill } from "./stored-bundles";
import { readHeadCode } from "./stored-runtime";
import {
  decideTool,
  listedTools,
  skillFileOf,
  visibleTools,
  type SkillFile,
  type ListedTools,
  type NotForPages,
} from "./stored-tools";
import { encode, type Wire } from "./stored-wire";

// Each artifact's own tools. The platform answers tools/list from the head's
// registry, listing only what the caller's decision would let it call; a tools/call reaches app
// code through serve.ts, the one path in. The listing holds open JSON, so it crosses RPC as
// stored-wire.ts's text.

export type ListToolsInput = Record<string, never>;
/** The registry entries this caller may call, and the revision that decided. */
export type ListToolsResult = Result<Wire<ListedTools>, Denied>;

/**
 * Listing tools and reading the skill are reads like discovery: the effective artifact.read, the
 * role and the credential's scope both, so a delegated sign-in without bricole:read is refused.
 */
function decideRead(sql: SqlStorage, caller: ActorCaller) {
  return decideArtifact("artifact.read", roleOf(sql, caller), caller.credential, []);
}

/** The head's registry, filtered to what this caller may call; empty when the head sets no mcp. */
export async function listTools(
  context: ObjectContext,
  caller: ActorCaller,
  _input: ListToolsInput,
): Promise<ListToolsResult> {
  const { sql } = context.storage;
  const allowed = decideRead(sql, caller);
  if (!allowed.ok) return allowed;
  const head = readHeadCode(sql);
  if (head === undefined) return { ok: false, error: { error: "not-found" } };
  const tools = head.mcp ? visibleTools(head.registry, allowed.value) : [];
  const skill = readHeadSkill(sql);
  return {
    ok: true,
    value: encode(listedTools, {
      tools,
      revision: head.revision,
      ...(skill === undefined ? {} : { skill: skillFileOf(skill) }),
    }),
  };
}

/** The head's skill file and its bytes, or not-found when it names none. */
export type ReadSkillResult = Result<SkillFile & { readonly bytes: Uint8Array }, Denied>;

/**
 * The bytes of the skill file the head names, its base's for an instance, for anyone the artifact
 * is shared with whose credential may read: the artifact's own MCP surface serves it.
 */
export async function readSkill(
  context: ObjectContext,
  caller: ActorCaller,
): Promise<ReadSkillResult> {
  const { sql } = context.storage;
  const allowed = decideRead(sql, caller);
  if (!allowed.ok) return allowed;
  const skill = readHeadSkill(sql);
  const bytes = skill && readBlobBytes(sql, skill.digest);
  if (skill === undefined || bytes === undefined)
    return { ok: false, error: { error: "not-found" } };
  return { ok: true, value: { ...skillFileOf(skill), bytes } };
}

export type DecideToolInput = { readonly name: string };
/** Whether a tools/call of `name` would pass, or the refusal it would get, in serveTool's order. */
export type DecideToolResult = Result<
  null,
  Denied | { readonly error: "unknown-tool" } | NotForPages
>;

/**
 * The decision serveTool makes before it enters app code, made alone and never entering it: the
 * head's registry, the live role, then the scope. The edge asks it before dispatch, so a call the
 * role allows but the scopes do not is answered as an HTTP step-up. serveTool decides
 * again when the call runs, and that decision is the one that holds.
 */
export function decideToolCall(
  context: ObjectContext,
  caller: ActorCaller,
  input: DecideToolInput,
): DecideToolResult {
  const { sql } = context.storage;
  const head = readHeadCode(sql);
  if (head === undefined) return { ok: false, error: { error: "not-found" } };
  const decision = decideTool(
    head.mcp ? head.registry : [],
    input.name,
    roleOf(sql, caller),
    caller.credential,
    head.bindings,
  );
  return decision.ok ? { ok: true, value: null } : decision;
}
