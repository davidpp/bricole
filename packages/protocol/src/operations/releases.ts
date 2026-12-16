import { z } from "zod";
import { Release } from "../artifact";
import { ArtifactId, Revision } from "../ids";
import { ReleaseChannel } from "../manifest";
import { define } from "./definition";

// An artifact's release channels, named pointers to its revisions that instances may
// follow. Pinning, following and creating an instance are manifests, so they have no operation.

const artifact = z.object({ artifact: ArtifactId });
const errors = [
  "unauthenticated",
  "insufficient_scope",
  "not-found",
  "forbidden",
  "invalid-request",
  "unavailable",
] as const;

export const setRelease = define({
  name: "setRelease",
  tool: "set_release",
  gate: { kind: "artifact", action: "artifact.publish" },
  scope: "bricole:write",
  http: { method: "PUT", path: "/api/artifacts/{artifact}/releases/{channel}" },
  input: {
    path: artifact.extend({ channel: ReleaseChannel }),
    body: z.object({ revision: Revision.nullable() }),
  },
  responses: [
    {
      when: "moved, or removed with revision: null",
      status: 200,
      body: {
        kind: "json",
        schema: z.union([Release, z.object({ channel: ReleaseChannel, revision: z.null() })]),
      },
    },
  ],
  errors: [...errors, "csrf"],
  description:
    "Point a release channel of this artifact at one of its revisions, creating the channel if needed, or remove the channel. revision null removes it. A channel is 1 to 32 lowercase letters, digits or -, starting with a letter; website is reserved. Any stored revision may be the target, the head or an older one, so moving a channel back withdraws a release; the empty bundle and a revision with a base cannot be. Releasing a revision is what lets others build on it: an artifact with no released revision cannot be a base. An instance that follows the channel notices a move within about a minute of a request to its app or tools, runs the new target's pending migrations on its own data and moves once they succeed, so release only code that keeps nothing about a caller or request in module scope. Removing a channel leaves its followers on what they serve. Requires the publish action.",
});

export const listReleases = define({
  name: "listReleases",
  tool: "list_releases",
  gate: { kind: "artifact", action: "artifact.base" },
  scope: "bricole:write",
  http: { method: "GET", path: "/api/artifacts/{artifact}/releases" },
  input: { path: artifact },
  responses: [
    {
      when: "the channels",
      status: 200,
      body: { kind: "json", schema: z.object({ releases: z.array(Release) }) },
    },
  ],
  errors,
  description:
    'List this artifact\'s release channels and the revision each points at. To run this app on your own files and data, create or publish an artifact whose manifest names it as base: {"artifact": "art_…", "channel": "<name>"} follows a channel, {"artifact": "art_…", "revision": n} pins a released revision. Requires the base action, which every viewer holds.',
});
