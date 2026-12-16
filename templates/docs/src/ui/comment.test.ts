import { expect, test } from "bun:test";
import { passageQuote } from "./comment";

test("a repeated passage points to the selected occurrence, without its edge spaces", () => {
  const text = "Keep these words and review these words later.";
  const start = text.lastIndexOf("these");
  const end = start + "these words".length;
  expect(passageQuote(text, start - 1, end + 1)).toEqual({
    exact: "these words",
    start,
    end,
    prefix: "Keep these words and review ",
    suffix: " later.",
  });
});

test("line breaks and whole emoji count toward the stored quote in UTF-16 units", () => {
  const exact = "🍎\nPick two";
  const side = "a".repeat(31);
  const text = `🍏${side}${exact}${side}🍏`;
  expect(passageQuote(text, 33, 33 + exact.length)).toEqual({
    exact,
    start: 33,
    end: 44,
    prefix: side,
    suffix: side,
  });
  expect(passageQuote(text, 33, 34)).toBeUndefined();
});

test("empty selections make no target and an oversized quote is never truncated", () => {
  expect(passageQuote(" \n\t", 0, 3)).toBeUndefined();
  const long = "x".repeat(2001);
  expect(passageQuote(long, 0, 2000)).toMatchObject({ exact: long.slice(0, 2000) });
  expect(passageQuote(long, 0, long.length)).toBe("too-long");
});
