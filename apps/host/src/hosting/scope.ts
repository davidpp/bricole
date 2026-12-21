import { parseArtifactId, type ArtifactId } from "@bricole/protocol";

declare global {
  interface Env {
    readonly MANAGED_DOMAIN?: string;
    readonly MANAGED_HOST_ID?: string;
    readonly MANAGED_OWNER_SUBJECT?: string;
  }
}

function managed(env: Env): boolean {
  if (env.MANAGED_DOMAIN === undefined && env.HOST_REGISTRY === undefined) {
    if (
      env.MANAGED_HOST_ID !== undefined ||
      env.MANAGED_OWNER_SUBJECT !== undefined ||
      env.MANAGED_GOOGLE_HOST !== undefined ||
      env.MANAGED_GOOGLE !== undefined ||
      env.GOOGLE_IDENTITY !== undefined ||
      env.MANAGED_SLUG_SUFFIX !== undefined
    )
      throw new Error("Managed identity on a static host");
    return false;
  }
  if (typeof env.MANAGED_DOMAIN !== "string" || !env.MANAGED_DOMAIN || !env.HOST_REGISTRY)
    throw new Error("Incomplete managed host configuration");
  return true;
}

/** Directory, artifact and loaded Worker names must never depend on a mutable host slug. */
export function scopedName(env: Env, name: string): string {
  if (!managed(env)) return name;
  const id = env.MANAGED_HOST_ID;
  if (typeof id !== "string" || !/^[a-f0-9]{24}$/.test(id))
    throw new Error("Missing or invalid managed host ID");
  return `${id}:${name}`;
}

export function directory(env: Env) {
  return env.DIRECTORY.get(env.DIRECTORY.idFromName(scopedName(env, "directory")));
}

export function artifactAddress(env: Env, id: ArtifactId): DurableObjectId {
  return env.ARTIFACTS.idFromName(scopedName(env, id));
}

export function artifactObject(env: Env, id: ArtifactId) {
  return env.ARTIFACTS.get(artifactAddress(env, id));
}

const nameKey = "managed-artifact-name";

/**
 * The object gets the deployment's bindings, not the edge's resolved host. An alarm or a
 * hibernated socket can wake it without the name, so keep the full address from create.
 * Never take the host from a caller or trust stored text without checking the object ID.
 */
export function artifactEnvironment(env: Env, ctx: DurableObjectState, creating?: ArtifactId): Env {
  const saved = ctx.storage.kv.get(nameKey);
  const name = ctx.id.name ?? saved;
  if (!managed(env)) {
    if (
      saved !== undefined ||
      (name !== undefined && (typeof name !== "string" || !parseArtifactId(name).ok))
    )
      throw new Error("Unexpected managed artifact on a static host");
    return env;
  }
  if (typeof name !== "string" || (saved !== undefined && saved !== name))
    throw new Error("Missing or conflicting managed artifact address");

  const [host, artifact, extra] = name.split(":");
  if (host === undefined || artifact === undefined || extra !== undefined)
    throw new Error("Malformed managed artifact address");
  const id = parseArtifactId(artifact);
  const scoped = { ...env, MANAGED_HOST_ID: host, APPS_LABEL_SUFFIX: `-${host}` };
  if (
    !id.ok ||
    (creating !== undefined && id.value !== creating) ||
    !artifactAddress(scoped, id.value).equals(ctx.id)
  )
    throw new Error("Wrong managed artifact address");

  if (creating !== undefined && saved === undefined) ctx.storage.kv.put(nameKey, name);
  return scoped;
}
