import { expect, test } from "bun:test";
import { revealTab } from "./reveal";

const tabs = new Set(["plan", "volunteers"]);
const exists = (tab: string) => tabs.has(tab);

test("a comment on another tab opens that tab, from the editor, History or the source view", () => {
  for (const away of [false, true])
    expect(revealTab({ named: "volunteers", open: "plan", exists, away })).toBe("volunteers");
});

test("a comment on the open tab leaves History or the source view for its live editor", () => {
  expect(revealTab({ named: "plan", open: "plan", exists, away: true })).toBe("plan");
  expect(revealTab({ named: null, open: "plan", exists, away: true })).toBe("plan");
});

test("the editor already on the comment's tab, or a tab that is gone, changes nothing", () => {
  expect(revealTab({ named: "plan", open: "plan", exists, away: false })).toBeNull();
  expect(revealTab({ named: null, open: "plan", exists, away: false })).toBeNull();
  for (const away of [false, true])
    expect(revealTab({ named: "compost", open: "plan", exists, away })).toBeNull();
});
