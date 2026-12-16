import { expect, test } from "bun:test";
import { parseIndex } from "./catalog";
import { agentsFile, closing, titleFrom } from "./closing";

const [entry] = parseIndex({
  templates: [
    {
      name: "alpha",
      title: "The alpha",
      description: "A fictional page for a field station. It has more to say.",
      path: "alpha",
      manifest: "alpha/template.json",
      skill: "alpha/SKILL.md",
      version: "0.1.0",
      license: "MIT",
      tags: { kind: "app", primitive: [], use: [] },
      default: true,
    },
  ],
});

test("a first title reads like a phrase and cannot break the quoted command", () => {
  expect(titleFrom("field-station")).toBe("Field station");
  expect(titleFrom("notes_2026")).toBe("Notes 2026");
  expect(titleFrom('a"$`b')).toBe("Ab");
  expect(titleFrom("---")).toBe("My app");
});

test("the closing lines are the next commands, relative to where the reader is", () => {
  expect(closing(entry!, "field-station", false, "Field station", "SKILL.md")).toBe(
    [
      "Created field-station from the alpha template.",
      "",
      "Next:",
      "  cd field-station",
      "  bun install",
      "  bun run build",
      "",
      "Set BRICOLE_URL to your host’s HTTPS address, then sign in once.",
      "Skip login if already signed in or if CI supplies an agent token through BRICOLE_TOKEN.",
      "  bunx bricole login",
      '  bunx bricole publish --title "Field station"',
      "",
      "Agents: read field-station/SKILL.md first.",
    ].join("\n"),
  );
  const here = closing(entry!, ".", true, "Field station", "SKILL.md");
  expect(here).toStartWith("Created the current folder from the alpha template.");
  expect(here).not.toContain("cd ");
  expect(here).toContain("Agents: read SKILL.md first.");
  expect(closing(entry!, "My notes", false, "My notes", "SKILL.md")).toContain("  cd 'My notes'");
});

test("AGENTS.md names the template, the build and publish commands and the manual", () => {
  const text = agentsFile(entry!, "field-station", "Field station", "SKILL.md");
  expect(text).toStartWith("# field-station\n");
  expect(text).toContain("The alpha template (`alpha`). A fictional page for a field station.\n");
  expect(text).toContain('`bunx bricole publish --title "Field station"`');
  expect(text).toContain("`bunx bricole login`");
  expect(text).toContain("BRICOLE_TOKEN");
  expect(text.split("\n").length).toBeLessThan(15);
});
