/** An existing installation keeps its original host and generated origin labels. */
type OriginalZone = {
  apps: string;
  host: string;
  labelSuffix: string;
};

function nested(a: string, b: string): boolean {
  return a.endsWith("." + b) || b.endsWith("." + a);
}

/** Return the first unsafe combination, before routing or reserving any names. */
export function zoneConflict(
  domain: string,
  apps: string,
  trusted: boolean,
  slugSuffix: string | undefined,
  original?: OriginalZone,
): string | undefined {
  if (
    nested(domain, apps) ||
    (original && (nested(domain, original.apps) || nested(apps, original.apps)))
  )
    return "a managed zone cannot be a parent or subdomain of another zone";
  const shared = domain === apps || original?.apps === domain || original?.apps === apps;
  if (shared !== trusted)
    return shared
      ? "sharing a zone requires tenancy.trustedApps: true; only share with trusted apps"
      : "omit tenancy.trustedApps when all zones are separate";
  if (!original) return;
  const { host, labelSuffix } = original;
  if (apps === original.apps && labelSuffix)
    return "sharing the original artifact zone requires an empty domains.labelSuffix";
  if (domain !== original.apps) return;
  if (!slugSuffix) return "sharing the original workspace zone requires tenancy.slugSuffix";
  if (
    host === "control." + domain ||
    host === "auth." + domain ||
    host.endsWith(slugSuffix + "." + domain)
  )
    return "domains.host conflicts with a managed address";
  // Unsuffixed original origins end with the hyphen and the full base32 artifact ID.
  if (!labelSuffix && /^-[a-z2-7]{26}$/.test(slugSuffix))
    return "tenancy.slugSuffix must not match an original artifact ID";
  if (labelSuffix && (labelSuffix.endsWith(slugSuffix) || slugSuffix.endsWith(labelSuffix)))
    return "tenancy.slugSuffix conflicts with domains.labelSuffix";
}

/** Existing website aliases can share the original zone, but not a managed authority or its descendants. */
export function aliasConflict(
  name: string,
  domain: string,
  apps: string,
  originalApps: string,
  slugSuffix: string | undefined,
): boolean {
  if (name === apps || nested(name, apps) || name === domain || domain.endsWith("." + name))
    return true;
  if (!name.endsWith("." + domain)) return false;
  if (domain !== originalApps || !slugSuffix) return true;
  const label = name
    .slice(0, -domain.length - 1)
    .split(".")
    .at(-1);
  return !label || label === "control" || label === "auth" || label.endsWith(slugSuffix);
}
