import { describe, expect, test } from "bun:test";
import { Failure, propertyRequest } from "./api";
import { chipsOf, choicesOf, focusAfter, refusal, settle } from "./properties";

// The card's decisions, without a DOM: what each key draws, what a write sends, and what the card
// does with the host's answer. Pressing keys and hearing a screen reader stay on the manual list.

const status = {
  key: "status",
  name: "Status",
  cardinality: "one" as const,
  options: [
    { id: "draft", name: "Draft" },
    { id: "canonical", name: "Canonical" },
    { id: "old", name: "Superseded", disabled: true },
  ],
};
const tags = { key: "tags", name: "Tags", cardinality: "many" as const };
const refused = (code: string, httpStatus: number, message = "") => ({
  ok: false as const,
  error: new Failure(code, httpStatus, message),
});

describe("propertyRequest", () => {
  test("is a PATCH of one key's change, with the page's CSRF token", () => {
    const { path, init } = propertyRequest(
      `art_${"a".repeat(26)}`,
      "tags",
      { add: ["Q4 plan"] },
      "csrf-1",
    );
    expect(path).toBe(`/api/artifacts/art_${"a".repeat(26)}/properties/tags`);
    expect(init.method).toBe("PATCH");
    expect(init.headers).toEqual({
      "Content-Type": "application/json",
      "X-Bricole-CSRF": "csrf-1",
    });
    expect(JSON.parse(String(init.body))).toEqual({ add: ["Q4 plan"] });
  });

  test("leaves the header out when the page has no token", () => {
    expect(propertyRequest("art_x", "tags", { remove: ["a"] }, undefined).init.headers).toEqual({
      "Content-Type": "application/json",
    });
  });
});

describe("chipsOf", () => {
  test("draws a pending addition after the held values, and replaces a `one` key's value", () => {
    expect(chipsOf(tags, ["field notes"], { add: "research" }, true)).toEqual([
      { value: "field notes", name: "field notes", unnamed: false, removable: true },
      { value: "research", name: "research", unnamed: false, note: "Saving", removable: false },
    ]);
    expect(
      chipsOf(status, ["draft"], { add: "canonical" }, true).map((chip) => chip.value),
    ).toEqual(["canonical"]);
  });

  test("marks a repeat in another case instead of drawing a second chip", () => {
    expect(chipsOf(tags, ["research"], { add: "Research" }, true)).toEqual([
      { value: "research", name: "research", unnamed: false, note: "Saving", removable: true },
    ]);
  });

  test("marks a pending removal, names options, and offers no Remove to a reader", () => {
    expect(chipsOf(status, ["canonical", "gone"], { remove: "canonical" }, false)).toEqual([
      { value: "canonical", name: "Canonical", unnamed: false, note: "Removing", removable: false },
      { value: "gone", name: "gone", unnamed: true, removable: false },
    ]);
  });
});

test("choicesOf offers the enabled options a key doesn't hold, and nothing once all are held", () => {
  expect(choicesOf(status, ["draft"])?.map((option) => option.id)).toEqual(["canonical"]);
  expect(choicesOf(status, ["draft", "canonical"])).toEqual([]);
  expect(choicesOf(tags, [])).toBeUndefined();
});

describe("settle", () => {
  test("an accepted write commits every key and empties the field", () => {
    const properties = { tags: ["research"], status: ["draft"] };
    expect(settle(tags, "add", "research", { ok: true, value: { properties } })).toEqual({
      saved: true,
      properties,
      announce: "Tags: added research.",
      clearsInput: true,
    });
  });

  test("a refusal rolls back, keeps the typed text and says why", () => {
    expect(
      settle(tags, "add", "x", refused("invalid-request", 400, "Value is out of bounds.")),
    ).toEqual({
      saved: false,
      error: "Value is out of bounds.",
      invalid: true,
      announce: "Value is out of bounds.",
      clearsInput: false,
    });
    const denied = settle(status, "add", "draft", refused("forbidden", 403));
    expect(denied.saved).toBe(false);
    expect(denied.clearsInput).toBe(false);
    expect(denied).not.toHaveProperty("properties");
  });
});

describe("focusAfter", () => {
  test("a refused Remove keeps focus on its own button", () => {
    expect(focusAfter("remove", false, "research", ["research"], true, true)).toEqual({
      remove: "research",
    });
  });

  test("a removal hands focus to the next value, then the control, then the heading", () => {
    expect(focusAfter("remove", true, "a", ["b"], true, true)).toEqual({ remove: "b" });
    expect(focusAfter("remove", true, "a", [], true, true)).toBe("control");
    // The last value of a disabled key: no Remove left and no control.
    expect(focusAfter("remove", true, "q3", [], true, false)).toBe("heading");
  });

  test("an addition returns to the control, or the heading once a select has nothing left", () => {
    expect(focusAfter("add", true, "a", ["a"], true, true)).toBe("control");
    expect(focusAfter("add", false, "a", [], true, true)).toBe("control");
    expect(focusAfter("add", true, "canonical", ["draft", "canonical"], true, false)).toBe(
      "heading",
    );
  });
});

test("each refusal says what happened and what to do, a stale session apart from a role", () => {
  expect(refusal("network", 0, "", "Tags")).toBe(
    "Couldn’t reach Bricole. Your change wasn’t saved; try again.",
  );
  expect(refusal("csrf", 403, "Send X-Bricole-CSRF…", "Tags")).toBe(
    "Your sign-in changed since this page loaded. Reload it and try again.",
  );
  expect(refusal("forbidden", 403, "Your role…", "Status")).toBe(
    "Your role here doesn’t allow changing Status. Ask an owner.",
  );
  expect(refusal("not-found", 404, "", "Tags")).toBe(
    "This artifact is no longer shared with you. Reload to check.",
  );
  expect(refusal("property-conflict", 409, "Tags changed meanwhile.", "Tags")).toBe(
    "Tags changed meanwhile. Reload to see the current values, then try again.",
  );
  // A 400 is the host's own words, which name what the key accepts.
  expect(
    refusal("invalid-request", 400, "Value is out of bounds or not an enabled option.", "Team"),
  ).toBe("Value is out of bounds or not an enabled option.");
  expect(refusal("unavailable", 503, "", "Tags")).toBe(
    "Bricole couldn’t save this change. Try again.",
  );
});
