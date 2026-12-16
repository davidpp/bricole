import { expect, test } from "bun:test";
import { bindSkipFocus } from "./skip";

// A stand-in for the page that records what the skip link does; the browser's own focus and
// address bar are on the manual list.
test("the skip link focuses main and leaves the address alone", () => {
  let listener: ((event: Event) => void) | undefined;
  let focused = false;
  let prevented = false;
  const link = {
    addEventListener: (type: string, handler: (event: Event) => void) => {
      if (type === "click") listener = handler;
    },
  };
  const root = {
    querySelectorAll: (selector: string) => (selector === "a[data-skip-focus]" ? [link] : []),
    getElementById: (id: string) =>
      id === "main-content" ? { focus: () => void (focused = true) } : null,
  } as unknown as Document;
  bindSkipFocus(root);
  listener?.({ preventDefault: () => void (prevented = true) } as Event);
  expect(prevented).toBe(true);
  expect(focused).toBe(true);
});
