import { expect, test } from "bun:test";
import { refusal } from "./refusal";

// Codex review of 62420e5, finding 4: the gate's decision reaches the edge whole, role before scope.

test("no grant reads as no artifact", () => {
  expect(refusal({ error: "not-found" })).toEqual({
    ok: false,
    error: { error: "not-found", message: expect.stringContaining("No artifact") },
  });
});

test("a role without the action is forbidden, naming the role", () => {
  const answer = refusal({ error: "forbidden", role: "contributor" });
  expect(answer.error.error).toBe("forbidden");
  expect(answer.error.message).toContain("contributor");
});

test("a role that allows it but scopes that do not is insufficient_scope, with the challenge naming every scope", () => {
  expect(refusal({ error: "insufficient_scope", scopes: ["bricole:write"] })).toEqual({
    ok: false,
    error: { error: "insufficient_scope", message: expect.stringContaining("bricole:write") },
    headers: { "WWW-Authenticate": 'Bearer error="insufficient_scope", scope="bricole:write"' },
  });
});

test("an operation the head's bindings do not allow is live-off", () => {
  expect(refusal({ error: "live-off" }).error.error).toBe("live-off");
});
