import { expect, test } from "bun:test";
import { Hono } from "hono";
import { ArtifactId } from "@bricole/protocol";
import type { HostEnv } from "../env";
import { enterWithTicket } from "./artifact-cookie";
import { setHostVisit, setOriginVisit } from "./visit-cookie";
import { randomSecret } from "./secret";

const artifact = ArtifactId.parse("art_" + "a".repeat(26));
const expiresAt = new Date(Date.now() + 60_000).toISOString();

for (const apps of [undefined, "hosts.example", "apps.example"]) {
  const managed = apps !== undefined;
  test(`only cross-site frames get partitioned cookies (apps: ${apps})`, async () => {
    const routes = new Hono<HostEnv>();
    routes.get("/member", async (c) => {
      if (!(await enterWithTicket(c, randomSecret(), artifact))) throw new Error("entry failed");
      return c.body(null);
    });
    routes.get("/visitor", (c) => {
      setOriginVisit(c, randomSecret(), expiresAt);
      return c.body(null);
    });
    routes.get("/shell", (c) => {
      setHostVisit(c, artifact, randomSecret(), expiresAt);
      return c.body(null);
    });
    const env = {
      ...(managed
        ? {
            APPS_DOMAIN: apps,
            MANAGED_DOMAIN: "hosts.example",
            MANAGED_HOST_ID: "a".repeat(24),
            HOST_REGISTRY: {},
          }
        : {}),
      DIRECTORY: {
        idFromName: () => ({}),
        get: () => ({
          redeemEntryTicket: async () => ({ ok: true, value: {} }),
          startArtifactSession: async () => ({ ok: true, value: { expiresAt } }),
        }),
      },
    };
    for (const path of ["/member", "/visitor", "/shell"]) {
      const result = await routes.request(path, {}, env);
      expect(result.status).toBe(200);
      const attributes = result.headers.get("set-cookie")?.split("; ").slice(1) ?? [];
      expect(attributes).toContain("Secure");
      expect(attributes).toContain("HttpOnly");
      expect(attributes).toContain("Path=/");
      expect(attributes.some((a) => /^domain=/i.test(a))).toBe(false);
      const framed = apps === "apps.example" && path !== "/shell";
      expect(attributes).toContain(framed ? "SameSite=None" : "SameSite=Lax");
      expect(attributes.includes("Partitioned")).toBe(framed);
    }
  });
}
