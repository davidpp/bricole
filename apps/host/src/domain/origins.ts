import { ArtifactId } from "@bricole/protocol";

// Where the host and each artifact answer: the one builder of these origins, for the
// edge's app-origin routes, the entry page, the shell page and the supervisor's tool calls alike. An artifact's origin is
// `art-<26>.<APPS_DOMAIN>`, its ID with `_` written as `-` because a DNS label may not hold `_`, on
// the scheme the request came in on, so `wrangler dev --local-protocol https` changes nothing
// here. The host uses HOST_DOMAIN when set and otherwise falls back to APPS_DOMAIN.

/**
 * APPS_DOMAIN as configured, or undefined when it is absent or empty: then no artifact origin
 * exists, and whatever needs one, a request on an artifact's origin, the frame or a tool call,
 * answers the configuration error instead. The generated Env types it as a string, but an absent
 * var is undefined at runtime.
 */
export function appsDomainOf(configured: string | undefined): string | undefined {
  return configured === undefined || configured === "" ? undefined : configured;
}

/** The configuration error's sentence, the same wherever an artifact origin is missing. */
export const noAppsDomain =
  "This host has no APPS_DOMAIN set, so it cannot serve an app on its own origin. Whoever runs the host sets it in the Worker's configuration.";

/**
 * The host's own origin, which frames every app and from which entry tickets come: HOST_DOMAIN
 * when it is set and not empty, else APPS_DOMAIN.
 */
export function hostOrigin(protocol: string, appsDomain: string, hostDomain?: string): string {
  return `${protocol}//${hostDomain === undefined || hostDomain === "" ? appsDomain : hostDomain}`;
}

/** The origin of artifact `id`'s app, such as `https://art-<26>.localhost:8794`. */
export function artifactOrigin(
  protocol: string,
  appsDomain: string,
  id: ArtifactId,
  labelSuffix = "",
): string {
  return `${protocol}//${id.replace(/^art_/, "art-")}${labelSuffix}.${appsDomain}`;
}

/** A visitor-facing website has a different origin from its signed-in artifact. */
export function websiteOrigin(
  protocol: string,
  appsDomain: string,
  id: ArtifactId,
  labelSuffix = "",
): string {
  return `${protocol}//site-${id.slice(4)}${labelSuffix}.${appsDomain}`;
}

/**
 * Where a share-link visitor opens the artifact's app: an origin of its own, so no
 * cookie or storage a member's app keeps on `art-` is ever a visitor's, and none a visitor's is a
 * member's.
 */
export function viewOrigin(
  protocol: string,
  appsDomain: string,
  id: ArtifactId,
  labelSuffix = "",
): string {
  return `${protocol}//view-${id.slice(4)}${labelSuffix}.${appsDomain}`;
}

/** A generated origin belongs to this installation only when the entire first label matches. */
export function generatedOriginOfLabel(label: string, labelSuffix = "") {
  if (!label.endsWith(labelSuffix)) return undefined;
  const plain = label.slice(0, label.length - labelSuffix.length);
  const match = /^(art|site|view)-(.+)$/.exec(plain);
  if (!match) return undefined;
  const id = ArtifactId.safeParse("art_" + match[2]);
  if (!id.success) return undefined;
  return { kind: labelKinds[match[1] as keyof typeof labelKinds], artifact: id.data } as const;
}

const labelKinds = { art: "artifact", site: "website", view: "visitor" } as const;

/** The private artifact named by a hostname already accepted by the origin router. */
export function artifactOfHostname(hostname: string, labelSuffix = ""): ArtifactId | undefined {
  const origin = generatedOriginOfLabel(hostname.split(".", 1)[0] ?? "", labelSuffix);
  return origin?.kind === "artifact" ? origin.artifact : undefined;
}

/** The artifact whose visitor origin a hostname already accepted by the origin router names. */
export function visitedOfHostname(hostname: string, labelSuffix = ""): ArtifactId | undefined {
  const origin = generatedOriginOfLabel(hostname.split(".", 1)[0] ?? "", labelSuffix);
  return origin?.kind === "visitor" ? origin.artifact : undefined;
}
