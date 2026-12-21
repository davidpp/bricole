import type { ArtifactId, ShareLink } from "@bricole/protocol";
import type { Denied } from "../../object/rpc";
import type { LinkState } from "../../object/operations/share-link";
import { artifactObject } from "../dispatch";
import { callerOf } from "../identity/authenticate";
import { organizationHost } from "../identity/organization-policy";
import type { Handler } from "./handler";
import { denied } from "./revision-answer";

// The share link's owner operations. The object keeps the secret; the link is built
// here, on the host's own origin, with the secret in the fragment, which a browser never sends.

function shareLink(url: URL, artifact: ArtifactId, state: LinkState): ShareLink {
  return {
    enabled: state.enabled,
    url: state.secret === null ? null : `${url.origin}/s/${artifact}#${state.secret}`,
    expiresAt: state.expiresAt,
    password: state.password,
    version: state.version,
  };
}

type Written =
  | { readonly ok: true; readonly value: LinkState }
  | {
      readonly ok: false;
      readonly error: Denied | { readonly error: "invalid-request"; readonly message: string };
    };

function answer(url: URL, artifact: ArtifactId, result: Written) {
  if (result.ok)
    return { ok: true, status: 200, json: shareLink(url, artifact, result.value) } as const;
  if (result.error.error === "invalid-request") return { ok: false, error: result.error } as const;
  return denied(result.error);
}

// A visit belongs to no one the organization admitted, so it would outlast whoever shared it.
const membersOnly = {
  ok: false,
  error: {
    error: "forbidden",
    message: "Share links are off in this workspace: its organization decides who may sign in.",
  },
} as const;

export const getShareLink: Handler<"getShareLink"> = async ({ env, auth, input, url }) => {
  const { artifact } = input.path;
  const found = await artifactObject(env, artifact).getShareLink(callerOf(auth));
  if (!found.ok) return denied(found.error);
  return { ok: true, status: 200, json: shareLink(url, artifact, found.value) };
};

export const setShareLink: Handler<"setShareLink"> = async ({ env, auth, input, url }) => {
  const { artifact } = input.path;
  const { enabled, expiresAt, password, requirePassword } = input.body;
  if (enabled && organizationHost(env)) return membersOnly;
  return answer(
    url,
    artifact,
    await artifactObject(env, artifact).setShareLink(callerOf(auth), {
      enabled,
      ...(expiresAt === undefined ? {} : { expiresAt }),
      ...(password === undefined ? {} : { password }),
      ...(requirePassword === undefined ? {} : { requirePassword }),
    }),
  );
};

export const resetShareLink: Handler<"resetShareLink"> = async ({ env, auth, input, url }) => {
  if (organizationHost(env)) return membersOnly;
  const { artifact } = input.path;
  return answer(url, artifact, await artifactObject(env, artifact).resetShareLink(callerOf(auth)));
};

export const setLinkPassword: Handler<"setLinkPassword"> = async ({ env, auth, input, url }) => {
  const { artifact } = input.path;
  return answer(
    url,
    artifact,
    await artifactObject(env, artifact).setLinkPassword(callerOf(auth), input.body.password),
  );
};
