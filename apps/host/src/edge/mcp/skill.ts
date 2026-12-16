import { skillEntry, type Skill, type SkillSource } from "@modelcontextprotocol/server/ext/skills";
import type { ArtifactId } from "@bricole/protocol";
import type { SkillFile } from "../../object/operations/stored-tools";
import type { ActorCaller } from "../../object/rpc";
import { artifactObject } from "../dispatch";

// The skill an artifact's manifest names, served on its own MCP surface through the
// SDK's Skills extension: one entry, its SKILL.md alone, read from the head the platform resolved.
// The extension requires a skill's URI to end in /<name>/SKILL.md, its frontmatter name, so the
// URI is skill://<art_id>/<name>/SKILL.md whatever the file's path in the bundle.

/** The frontmatter `name`, read only to place the URI; skillEntry then checks the file in full. */
function frontmatterName(text: string): string | undefined {
  const block = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1];
  const line = block?.split(/\r?\n/).find((each) => /^name\s*:/.test(each));
  return line
    ?.replace(/^name\s*:\s*/, "")
    .trim()
    .replace(/^(["'])(.*)\1$/, "$2");
}

type Loaded = { readonly skill: Skill; readonly text: string } | undefined;

/**
 * The source for one request's server. It reads the bytes once, when a client first asks, and
 * serves no skill when they no longer match the file tools/list named, or when the file is not a
 * valid skill.
 */
export function skillSource(
  env: Env,
  artifact: ArtifactId,
  caller: ActorCaller,
  named: SkillFile,
): SkillSource {
  let loading: Promise<Loaded> | undefined;
  const load = (): Promise<Loaded> =>
    (loading ??= (async () => {
      const read = await artifactObject(env, artifact).readSkill(caller);
      if (!read.ok || read.value.digest !== named.digest) return undefined;
      const text = new TextDecoder().decode(read.value.bytes);
      const name = frontmatterName(text);
      if (name === undefined) return undefined;
      try {
        return { skill: await skillEntry(`${artifact}/${name}`, { "SKILL.md": text }), text };
      } catch (error) {
        console.warn(`artifact ${artifact}'s skill ${named.path} is not served`, error);
        return undefined;
      }
    })());
  return {
    async list() {
      const loaded = await load();
      return { skills: loaded === undefined ? [] : [loaded.skill] };
    },
    async get(uri) {
      const loaded = await load();
      return loaded?.skill.uri === uri ? loaded.skill : undefined;
    },
    async read(uri) {
      const loaded = await load();
      return loaded?.skill.uri === uri ? { text: loaded.text } : undefined;
    },
  };
}
