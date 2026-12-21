import { z } from "zod";

import { googleIssuer } from "./google";

export type OrganizationTarget = {
  issuer: string;
  audience: string;
  externalId: string;
  ip: string;
};

type OrganizationService = {
  start(input: OrganizationTarget & { callback: string; state: string }): Promise<unknown>;
  exchange(
    input: OrganizationTarget & { kind: "session" | "agent"; code: string; state?: string },
  ): Promise<unknown>;
};

declare global {
  interface Env {
    readonly MANAGED_ORGANIZATION_ID?: string;
    readonly MANAGED_ORGANIZATION_ISSUER?: string;
    readonly ORGANIZATION_IDENTITY?: OrganizationService;
  }
}

/** Issuers are compared byte for byte, so only a plain HTTPS URL in its one spelling names one. */
export const organizationIssuer = z
  .string()
  .max(255)
  .refine((value) => {
    const url = URL.parse(value);
    return (
      url?.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      !value.includes("?") &&
      !value.includes("#") &&
      (url.href === value || url.href === value + "/") &&
      url.origin !== googleIssuer
    );
  });

/** Managed organizations use a private adapter, never the shared Google broker. */
export function organizationReady(env: Env): boolean {
  return (
    !!env.MANAGED_DOMAIN &&
    !!env.ORGANIZATION_IDENTITY &&
    organizationIssuer.safeParse(env.MANAGED_ORGANIZATION_ISSUER).success &&
    env.MANAGED_GOOGLE === undefined &&
    env.GOOGLE_IDENTITY === undefined
  );
}
