import { z } from "zod";
import { EventList, ListEventsQuery } from "../facts";
import { ArtifactId } from "../ids";
import { define } from "./definition";

// The event log's operation: reading an artifact's event log by cursor.

export const listEvents = define({
  name: "listEvents",
  tool: "list_events",
  gate: { kind: "artifact", action: "artifact.read" },
  scope: "bricole:read",
  http: { method: "GET", path: "/api/artifacts/{artifact}/events" },
  input: { path: z.object({ artifact: ArtifactId }), query: ListEventsQuery },
  responses: [
    { when: "the facts after `after`", status: 200, body: { kind: "json", schema: EventList } },
  ],
  errors: [
    "unauthenticated",
    "insufficient_scope",
    "not-found",
    "forbidden",
    "invalid-request",
    "unavailable",
  ],
  description:
    "List what happened on the artifact after a sequence number, oldest first: publishes and rollbacks, grant changes, comments posted, resolved and reopened, the website released or taken offline, deletion, and calls to tools that do more than read. Each fact is {seq, at, type, actor, via?, credential, refs}: who acted, through which connection and credential, and the IDs of what changed, never its content. With artifact.publish you see the tok_ or con_ ID (never a secret) and via; without it, credential is its {kind} alone and via is left out. You see a comment fact only with comments.read, a grant fact with people.list and a tool fact with artifact.publish; one you cannot see still moves next, so list after next to catch up without gaps.",
});
