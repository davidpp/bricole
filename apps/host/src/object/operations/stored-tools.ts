import {
  ManifestFile,
  readToolActions,
  Revision,
  ToolCallAnswer,
  ToolEntry,
  ToolRegistry,
  type Action,
  type Binding,
  type Result,
  type Role,
} from "@bricole/protocol";
import type { Credential } from "../../domain/actions";
import { decideArtifact, type Refusal } from "../../domain/gate";
import type { Codec } from "./stored-wire";

// The decision on an artifact's own tools, for tools/list, discovery and
// tools/call alike: a tool is listed only if this caller's call to it would pass, and a call is
// refused in one order, no grant, an unknown tool, the role, then the scope. Each surface projects
// what visibleTools keeps in its own shape.

/**
 * A stored registry's tools, in their order. A stored registry may carry fields today's schema
 * does not name, which are dropped, or an entry it no longer accepts, which is never offered.
 */
export function registryOf(stored: readonly unknown[]): ToolEntry[] {
  return stored.flatMap((tool) => {
    const entry = ToolEntry.safeParse(tool);
    return entry.success ? [entry.data] : [];
  });
}

/**
 * The registry's tools a caller holding the effective `actions` may call, in the order tools/list
 * gave them: a tool's action among them is exactly when decideTool lets the call through.
 */
export function visibleTools(
  registry: readonly ToolEntry[],
  actions: ReadonlySet<Action>,
): ToolEntry[] {
  return registry.filter((tool) => actions.has(tool.action));
}

export type ToolDecision = { readonly tool: ToolEntry; readonly actions: ReadonlySet<Action> };

/** Why a call relayed from another artifact's page was refused: the tool did not opt in. */
export type NotForPages = { readonly error: "not-for-pages" };

/**
 * Whether this caller may call `name`, with the caller's effective actions when it may. A call
 * relayed from another artifact's page (`fromPage`) also needs a read tool that set
 * bricole/pages, decided after the grant and the tool's name, so those keep their answers.
 */
export function decideTool(
  registry: ToolRegistry,
  name: string,
  role: Role | undefined,
  credential: Credential,
  bindings: readonly Binding[],
  fromPage = false,
): Result<ToolDecision, Refusal | { readonly error: "unknown-tool" } | NotForPages> {
  if (role === undefined) return { ok: false, error: { error: "not-found" } };
  const tool = registry.find((entry) => entry.name === name);
  if (tool === undefined) return { ok: false, error: { error: "unknown-tool" } };
  if (fromPage && !(tool.pages === true && readToolActions.has(tool.action)))
    return { ok: false, error: { error: "not-for-pages" } };
  const decision = decideArtifact(tool.action, role, credential, bindings);
  return decision.ok ? { ok: true, value: { tool, actions: decision.value } } : decision;
}

/** A skill file as agents are told of it: where it is in the bundle, and what to verify it by. */
export type SkillFile = Pick<ManifestFile, "path" | "digest" | "size">;

export const skillFileOf = ({ path, digest, size }: SkillFile): SkillFile => ({
  path,
  digest,
  size,
});

/**
 * The tools a caller may call at the head, with the revision that decided, as listTools sends
 * them, and the skill file the head names, whose bytes readSkill answers.
 */
export type ListedTools = {
  readonly tools: ToolRegistry;
  readonly revision: Revision;
  readonly skill?: SkillFile;
};

export const listedTools: Codec<ListedTools> = {
  parse(input) {
    const sent = input as { tools?: unknown; revision?: unknown; skill?: unknown };
    const skill = sent.skill === undefined ? undefined : SkillFileSchema.parse(sent.skill);
    return {
      tools: ToolRegistry.parse(sent.tools),
      revision: Revision.parse(sent.revision),
      ...(skill === undefined ? {} : { skill }),
    };
  },
};

const SkillFileSchema = ManifestFile.pick({ path: true, digest: true, size: true });

/** An app's tools/call answer as it came, with the revision that ran it, as callTool sends it. */
export type ToolAnswer = ToolCallAnswer & {
  readonly isError: boolean;
  readonly revision: Revision;
};

export const toolAnswer: Codec<ToolAnswer> = {
  parse(input) {
    const sent = input as { isError?: unknown; revision?: unknown };
    const { content, structuredContent } = ToolCallAnswer.parse(sent);
    return {
      content,
      ...(structuredContent === undefined ? {} : { structuredContent }),
      isError: sent.isError === true,
      revision: Revision.parse(sent.revision),
    };
  },
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * A tools/call result as the platform passes it on, or why it cannot: content must be a list of
 * objects, structuredContent an object when present, and isError a boolean when present.
 */
export function answerOf(
  result: Readonly<Record<string, unknown>>,
): Result<Omit<ToolAnswer, "revision">, string> {
  const { content, structuredContent, isError } = result;
  if (!Array.isArray(content) || !content.every(isObject))
    return { ok: false, error: "The app's tools/call answered no list of content objects." };
  if (structuredContent !== undefined && !isObject(structuredContent))
    return {
      ok: false,
      error: "The app's tools/call answered structuredContent that is not an object.",
    };
  if (isError !== undefined && typeof isError !== "boolean")
    return { ok: false, error: "The app's tools/call answered an isError that is not a boolean." };
  return {
    ok: true,
    value: {
      content,
      ...(structuredContent === undefined ? {} : { structuredContent }),
      isError: isError === true,
    },
  };
}
