type Binding = { readonly type: string; readonly name: string; readonly [key: string]: unknown };

/**
 * What a deploy does to the deployed public website policy. Turning websites off keeps each
 * artifact's released revision, so losing the setting would put them all back online: an omitted
 * key is refused, and only an explicit true reopens them. A deployed value this release cannot
 * read counts as off, as the host itself treats it.
 */
export function publicWebsitesChange(
  worker: string,
  wanted: boolean | undefined,
  bindings: readonly Binding[],
): { readonly refusal?: string; readonly warning?: string } {
  const deployed = bindings.find((binding) => binding.name === "MANAGED_PUBLIC_WEBSITES");
  const on =
    deployed === undefined || (deployed.type === "plain_text" && deployed["text"] === "true");
  if (on)
    return wanted === false
      ? {
          warning:
            "tenancy.publicWebsites: false takes every workspace's public websites offline, the original workspace's and its aliases included. Released revisions are kept.",
        }
      : {};
  if (wanted === undefined)
    return {
      refusal: `${worker}: public websites are turned off and the file omits tenancy.publicWebsites. Set it to false to keep them off, or to true to serve every released website again.`,
    };
  return wanted
    ? {
        warning:
          "tenancy.publicWebsites: true serves every website that was live when they were turned off, unless its owner has since taken it offline.",
      }
    : {};
}
