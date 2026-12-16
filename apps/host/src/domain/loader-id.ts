import type { ArtifactId, Binding, Digest } from "@bricole/protocol";

// Loaded code is named by everything that makes it: the Worker Loader caches by ID,
// and a reused ID served stale code after a fix. So the ID is
// `<art_id>:` + sha256(codeDigest ‖ runtimeConfigDigest ‖ wrapperVersion). Assets are not in it,
// so a publish that changes only a stylesheet keeps the running instance.

/** Exactly what the loader receives from the bundle. */
export type CodeIdentity = {
  readonly main: string;
  readonly modules: readonly { readonly path: string; readonly digest: Digest }[];
  readonly compatibilityDate: string;
  readonly bindings: readonly Binding[];
};

/**
 * What the host passes the loader beside the code: which instance it is, the names in `env`, the
 * outbound policy and the limits. The head and its runner share a facet; a candidate never does.
 */
export type RuntimeConfig = {
  readonly instance: "head" | "runner" | "candidate";
  readonly env: readonly string[];
  readonly outbound: "none";
  readonly limits: { readonly cpuMs?: number; readonly subRequests?: number };
};

type Sha256 = (text: string) => Promise<string>;

/** The canonical text of one part: keys in a fixed order, lists sorted where order means nothing. */
export function codeText(code: CodeIdentity | null): string {
  if (code === null) return "runner";
  return JSON.stringify([
    code.main,
    code.modules
      .toSorted((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
      .map((module) => [module.path, module.digest]),
    code.compatibilityDate,
    code.bindings.toSorted(),
  ]);
}

export function configText(config: RuntimeConfig): string {
  return JSON.stringify([
    config.instance,
    config.env.toSorted(),
    config.outbound,
    config.limits.cpuMs ?? null,
    config.limits.subRequests ?? null,
  ]);
}

/** `<art_id>:<hex>`, the ID the loader caches the code under. `null` code is the runner alone. */
export async function loaderId(
  artifact: ArtifactId,
  code: CodeIdentity | null,
  config: RuntimeConfig,
  wrapperVersion: string,
  sha256: Sha256,
): Promise<string> {
  const parts = [await sha256(codeText(code)), await sha256(configText(config)), wrapperVersion];
  return `${artifact}:${await sha256(parts.join("\n"))}`;
}
