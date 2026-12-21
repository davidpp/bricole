import { isOriginal } from "../../hosting/promotion";

/**
 * Only frames hosted across sites need cross-site delivery. Their credentials
 * belong to the browser's top-level site partition.
 */
export function frameCookie(env: Env) {
  return {
    httpOnly: true,
    secure: true,
    path: "/",
    ...(env.MANAGED_HOST_ID === undefined ||
    isOriginal(env) ||
    env.APPS_DOMAIN === env.MANAGED_DOMAIN
      ? { sameSite: "Lax" as const }
      : { sameSite: "None" as const, partitioned: true }),
  } as const;
}
