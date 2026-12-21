import { decodedLength } from "../../domain/manifest";
import { artifactObject, newArtifactId } from "../dispatch";
import { callerOf } from "../identity/authenticate";
import { directory } from "../identity/store";
import type { Handler } from "./handler";
import { actingRefusal, hostGate } from "./host-gate";
import { revisionAnswer } from "./revision-answer";

/**
 * Create, gated by the host action artifacts.create, which a creator or an admin
 * holds and no artifact role grants. The body has arrived by now, and the directory
 * accepts the create only if the caller's credential and host role still hold it, so a demotion
 * during a long upload creates nothing. With a requestKey it also reserves (actor, key) → art_…
 * in that transaction, so a retry after a lost answer reaches the same artifact, and its object
 * compares the request with the one that created it.
 */
export const createArtifact: Handler<"createArtifact"> = async ({ env, auth, input, url }) => {
  const allowed = hostGate("artifacts.create", auth);
  if (!allowed.ok) return allowed;
  // The operator names no actor, so nothing could own what it created.
  if ("kind" in auth)
    return {
      ok: false,
      error: { error: "forbidden", message: "The operator token cannot own an artifact." },
    };
  const proposed = newArtifactId();
  const bytes =
    env.MANAGED_HOST_ID === undefined
      ? 0
      : Object.values(input.body.content ?? {}).reduce(
          (total, file) => total + decodedLength(file),
          0,
        );
  const accepted = await directory(env).acceptCreate(
    { kind: "actor", actor: auth.actor.id, source: auth.source },
    input.body.requestKey,
    proposed,
    bytes,
  );
  if (!accepted.ok)
    return accepted.error.error === "too-large"
      ? { ok: false, error: accepted.error }
      : actingRefusal(accepted.error);
  const id = accepted.value;
  const created = await artifactObject(env, id).create(callerOf(auth), {
    id,
    request: input.body,
    reserved: id !== proposed,
  });
  if (!created.ok) return { ok: false, error: created.error };
  const { json, etag } = revisionAnswer(url, created.value);
  return {
    ok: true,
    status: 201,
    json,
    headers: { ETag: etag, Location: `/api/artifacts/${id}` },
  };
};
