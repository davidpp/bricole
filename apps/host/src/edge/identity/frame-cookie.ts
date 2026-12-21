import { isOriginal } from "../../hosting/promotion";

/**
 * A managed shell embeds its apps across sites. Only the frame credentials need
 * cross-site delivery, and they belong to the browser's top-level site partition.
 */
export function frameCookie(env: Env) {
  return {
    httpOnly: true,
    secure: true,
    path: "/",
    ...(env.MANAGED_HOST_ID === undefined || isOriginal(env)
      ? { sameSite: "Lax" as const }
      : { sameSite: "None" as const, partitioned: true }),
  } as const;
}
