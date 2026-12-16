import { describe, expect, test } from "bun:test";
import { snapOffset } from "./snap";

// Offsets are UTF-16 units into an anchored element's text, as the annotator measures them.
describe("snapOffset", () => {
  const title = "Week of Nov 23";

  test("a point inside a word moves to that word's edge in the direction asked", () => {
    // Shift+Right from inside "Week" leaves "k of Nov 23"; the start widens back to "Week".
    expect(snapOffset(title, 3, "backward")).toBe(0);
    expect(snapOffset(title, 3, "forward")).toBe(4);
    expect(snapOffset("Field trip. Lunch ordered.", 21, "forward")).toBe(25);
  });

  test("a point between words, or at a text's edge, stays", () => {
    expect(snapOffset(title, 4, "backward")).toBe(4);
    expect(snapOffset(title, 5, "forward")).toBe(5);
    expect(snapOffset(title, 0, "forward")).toBe(0);
    expect(snapOffset(title, title.length, "backward")).toBe(title.length);
    // Punctuation is not a word, so a selection ending after "trip" keeps its period out.
    expect(snapOffset("Field trip. Lunch", 10, "forward")).toBe(10);
  });

  test("apostrophes and hyphens are part of a word", () => {
    expect(snapOffset("Charlotte's Web, T-shirt", 3, "forward")).toBe(11);
    expect(snapOffset("Charlotte's Web, T-shirt", 19, "backward")).toBe(17);
    expect(snapOffset("Charlotte’s Web", 10, "forward")).toBe(11);
  });

  test("accented letters and combining marks are part of a word", () => {
    expect(snapOffset("Mme Côté's class", 6, "forward")).toBe(10);
    const composed = "Coté class"; // "e" followed by a combining acute accent
    expect(snapOffset(composed, 2, "forward")).toBe(5);
  });

  test("an astral letter moves as one character, never splitting its surrogate pair", () => {
    const text = "𝒜𝒷 day"; // two mathematical script letters, two UTF-16 units each
    expect(snapOffset(text, 2, "forward")).toBe(4);
    expect(snapOffset(text, 2, "backward")).toBe(0);
  });

  test("emoji are not words", () => {
    expect(snapOffset("pizza🍕day", 5, "forward")).toBe(5);
    expect(snapOffset("pizza🍕day", 7, "backward")).toBe(7);
  });

  test("an offset past either end is clamped", () => {
    expect(snapOffset("Pack lunch", 40, "forward")).toBe(10);
    expect(snapOffset("Pack lunch", -2, "backward")).toBe(0);
  });
});
