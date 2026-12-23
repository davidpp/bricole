import { z } from "zod";
import { ArtifactId, Revision } from "../ids";
import { define } from "./definition";

const path = z.object({ artifact: ArtifactId });
const state = z.object({
  title: z.string(),
  headRevision: Revision,
  liveRevision: Revision.nullable(),
  url: z.url(),
  customUrls: z.array(z.url()),
});
const website = {
  gate: { kind: "artifact", action: "grants.manage" },
  scope: "bricole:share",
  responses: [{ when: "website settings", status: 200, body: { kind: "json", schema: state } }],
} as const;
const errors = [
  "unauthenticated",
  "insufficient_scope",
  "not-found",
  "forbidden",
  "unavailable",
  "invalid-request",
] as const;

export const getWebsite = define({
  ...website,
  name: "getWebsite",
  tool: "get_public_website",
  legacyTool: "get_website",
  http: { method: "GET", path: "/api/artifacts/{artifact}/website" },
  input: { path },
  errors,
  description:
    "Read the direct website URL, configured custom URLs, current artifact revision, and live website revision. A null liveRevision means the website is offline. A managed installation's operator can turn public websites off: liveRevision then keeps the released revision, but no address serves it. Requires an owner.",
});

export const setWebsite = define({
  ...website,
  name: "setWebsite",
  tool: "set_public_website",
  legacyTool: "set_website",
  http: { method: "PUT", path: "/api/artifacts/{artifact}/website" },
  input: { path, body: z.object({ revision: Revision.nullable() }) },
  errors: [...errors, "csrf", "stale-revision"],
  description:
    "Publish the named current artifact revision to its public website, or take the website offline. revision null takes it offline. Anyone can open the released web files and submit to its declared public POST paths without signing in. Later artifact revisions go live only when explicitly released. Where the operator has turned public websites off, a release answers forbidden and revision null still works. Requires an owner.",
});
