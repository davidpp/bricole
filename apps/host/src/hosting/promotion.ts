declare global {
  interface Env {
    readonly MANAGED_APPS_DOMAIN?: string;
    readonly MANAGED_ACCESS_TEAM_DOMAIN?: string;
    readonly MANAGED_ACCESS_AUD?: string;
  }
}

/** The original directory predates host IDs. No registry allocation may take this address. */
export const originalId = "000000000000000000000000";

export function isOriginal(env: Env): boolean {
  return !!env.MANAGED_APPS_DOMAIN && env.MANAGED_HOST_ID === originalId;
}
