import { describe, expect, test } from "bun:test";
import { shellEntry } from "./assets";

describe("shellEntry", () => {
  test("links the shell's fingerprinted script and stylesheets from the root", () => {
    const manifest = {
      "src/chrome/shell.ts": {
        file: "assets/shell-D3RGjdgs.js",
        name: "shell",
        src: "src/chrome/shell.ts",
        isEntry: true,
        css: ["assets/shell-CaId12h7.css"],
      },
    };
    expect(shellEntry(manifest)).toEqual({
      scriptSrc: "/assets/shell-D3RGjdgs.js",
      styleHrefs: ["/assets/shell-CaId12h7.css"],
    });
  });

  test("has no stylesheets when the entry lists none", () => {
    expect(shellEntry({ "src/chrome/shell.ts": { file: "assets/c.js" } })).toEqual({
      scriptSrc: "/assets/c.js",
      styleHrefs: [],
    });
  });

  test("is undefined without a shell entry, so the page renders without it", () => {
    expect(shellEntry({})).toBeUndefined();
    expect(shellEntry(null)).toBeUndefined();
    expect(shellEntry({ "src/chrome/shell.ts": { name: "shell" } })).toBeUndefined();
    expect(shellEntry({ "src/chrome/shell.ts": "assets/c.js" })).toBeUndefined();
    expect(shellEntry({ "src/chrome/shell.ts": { file: 7 } })).toBeUndefined();
  });

  test("skips stylesheet entries that are not paths", () => {
    expect(
      shellEntry({
        "src/chrome/shell.ts": { file: "assets/c.js", css: ["assets/c.css", 3, null] },
      }),
    ).toEqual({ scriptSrc: "/assets/c.js", styleHrefs: ["/assets/c.css"] });
    expect(
      shellEntry({ "src/chrome/shell.ts": { file: "assets/c.js", css: "assets/c.css" } }),
    ).toEqual({
      scriptSrc: "/assets/c.js",
      styleHrefs: [],
    });
  });
});
