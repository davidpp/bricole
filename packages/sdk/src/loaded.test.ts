import { expect, test } from "bun:test";
import { loadedRevision } from "./loaded";

// The revision the host stamped on this document's own response, as the browser lists it in the
// navigation entry's serverTiming (Resource Timing): never the head the context reads later.

const entry = (...timings: { name: string; description: string }[]) => ({ serverTiming: timings });

test("reads the host's stamp from the navigation entry, among the app's own metrics", () => {
  expect(loadedRevision([entry({ name: "bricole-revision", description: "7" })])).toBe(7);
  expect(
    loadedRevision([
      entry(
        { name: "app", description: "12" },
        { name: "bricole-revision", description: "7" },
        { name: "cfEdge", description: "" },
      ),
    ]),
  ).toBe(7);
});

test("trusts no stamp when there are two, since the host sends one and their order is not kept", () => {
  expect(
    loadedRevision([
      entry(
        { name: "bricole-revision", description: "99" },
        { name: "bricole-revision", description: "7" },
      ),
    ]),
  ).toBeUndefined();
});

test("counts a stamp in any case, as the host reserves the name, and trusts only the host's spelling", () => {
  // The host strips every spelling an app sends, so a second one in another case is ambiguous.
  for (const name of ["BRICOLE-REVISION", "Bricole-Revision"]) {
    expect(
      loadedRevision([
        entry({ name, description: "99" }, { name: "bricole-revision", description: "7" }),
      ]),
    ).toBeUndefined();
    expect(
      loadedRevision([
        entry({ name: "bricole-revision", description: "7" }, { name, description: "99" }),
      ]),
    ).toBeUndefined();
    // Alone, a spelling the host never sends is not its stamp.
    expect(loadedRevision([entry({ name, description: "7" })])).toBeUndefined();
  }
});

test("is undefined without a stamp it can trust, so the context's revision stands", () => {
  expect(loadedRevision([])).toBeUndefined();
  expect(loadedRevision([{}])).toBeUndefined();
  expect(loadedRevision([entry({ name: "app", description: "7" })])).toBeUndefined();
  for (const description of ["", "0", "-1", "7.5", "1e3", " 7", "seven", "9007199254740993"])
    expect(loadedRevision([entry({ name: "bricole-revision", description })])).toBeUndefined();
});
