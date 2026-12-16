import { expect, test } from "bun:test";
import { ActorId } from "@bricole/protocol";
import { subscriberOf, toSubscriber, upgradeRequest, type Subscriber } from "./subscriber";

// The subscriber crosses from the edge to the supervisor in one header, and lives on in each
// socket's attachment: whatever comes back is parsed before the holder trusts it.

const viewer: Subscriber = {
  actor: ActorId.parse(`act_${"a".repeat(26)}`),
  credential: { kind: "session" },
  proof: { kind: "artifact-cookie", digest: "d1" },
  expiresAt: "2026-11-24T10:00:00.000Z",
};

test("the edge's upgrade request carries the subscriber and nothing the client sent", () => {
  const request = upgradeRequest("http://localhost/a/art_x/events", viewer);
  expect(subscriberOf(request)).toEqual(viewer);
  expect([...request.headers.keys()].toSorted()).toEqual(["bricole-subscriber", "upgrade"]);
});

test("a subscriber that does not parse is refused, whatever part is wrong", () => {
  expect(toSubscriber({ ...viewer, actor: "someone" })).toBeUndefined();
  expect(toSubscriber({ ...viewer, credential: { kind: "cookie" } })).toBeUndefined();
  expect(toSubscriber({ ...viewer, proof: { kind: "password", digest: "d1" } })).toBeUndefined();
  expect(toSubscriber({ ...viewer, expiresAt: 5 })).toBeUndefined();
  expect(
    toSubscriber({
      ...viewer,
      credential: { kind: "delegated", tokenScopes: ["bricole:admin"], connectionScopes: [] },
    }),
  ).toBeUndefined();
  expect(
    subscriberOf(new Request("http://localhost/", { headers: { "bricole-subscriber": "{" } })),
  ).toBeUndefined();
});

test("a token subscriber has no expiry, and a delegated one keeps its scopes", () => {
  const token: Subscriber = {
    actor: viewer.actor,
    credential: { kind: "service-token" },
    proof: { kind: "token", digest: "d2" },
  };
  expect(toSubscriber(token)).toEqual(token);
  const delegated: Subscriber = {
    ...token,
    credential: {
      kind: "delegated",
      tokenScopes: ["bricole:read"],
      connectionScopes: ["bricole:read"],
    },
  };
  expect(toSubscriber(delegated)).toEqual(delegated);
});
