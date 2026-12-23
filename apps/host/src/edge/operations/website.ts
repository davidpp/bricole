import type { ArtifactId } from "@bricole/protocol";
import { appsDomainOf, noAppsDomain, websiteOrigin } from "../../domain/origins";
import { artifactObject } from "../dispatch";
import { callerOf } from "../identity/authenticate";
import type { Handler } from "./handler";
import { denied } from "./revision-answer";

function addresses(env: Env, protocol: string, domain: string, artifact: ArtifactId) {
  const aliases: Readonly<Record<string, string>> = env.PUBLIC_WEBSITE_HOSTS ?? {};
  return {
    url: websiteOrigin(protocol, domain, artifact, env.APPS_LABEL_SUFFIX),
    customUrls: Object.entries(aliases)
      .filter(([, target]) => target === artifact)
      .map(([hostname]) => `${protocol}//${hostname}`),
  };
}

export const getWebsite: Handler<"getWebsite"> = async ({ env, auth, input, url }) => {
  const domain = appsDomainOf(env.APPS_DOMAIN);
  if (!domain) return { ok: false, error: { error: "unavailable", message: noAppsDomain } };
  const { artifact } = input.path;
  const found = await artifactObject(env, artifact).getWebsite(callerOf(auth));
  if (!found.ok) return denied(found.error);
  return {
    ok: true,
    status: 200,
    json: { ...found.value, ...addresses(env, url.protocol, domain, artifact) },
  };
};

export const setWebsite: Handler<"setWebsite"> = async ({ env, auth, input, url }) => {
  const domain = appsDomainOf(env.APPS_DOMAIN);
  if (!domain) return { ok: false, error: { error: "unavailable", message: noAppsDomain } };
  const { artifact } = input.path;
  const result = await artifactObject(env, artifact).setWebsite(
    callerOf(auth),
    input.body.revision,
  );
  if (!result.ok) {
    if (result.error.error === "stale-revision")
      return {
        ok: false,
        error: {
          ...result.error,
          message: "A newer revision is ready. Review it before publishing to the website.",
        },
      };
    if (result.error.error === "websites-off")
      return {
        ok: false,
        error: {
          error: "forbidden",
          message:
            "The operator of this Bricole installation has turned off public websites. The artifact still works for the people it is shared with.",
        },
      };
    if (result.error.error === "invalid-request") return { ok: false, error: result.error };
    return denied(result.error);
  }
  return {
    ok: true,
    status: 200,
    json: { ...result.value, ...addresses(env, url.protocol, domain, artifact) },
  };
};
