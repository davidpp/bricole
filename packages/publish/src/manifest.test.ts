import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BaseRef } from "@bricole/protocol";
import { CliError } from "./errors";
import { buildBundle, mediaType, migrationName } from "./manifest";

test("a migration is named by its file, or by its folder in drizzle-kit's folder layout", () => {
  expect(migrationName("drizzle/0000_init.sql")).toBe("0000_init");
  expect(migrationName("0001_notes.sql")).toBe("0001_notes");
  expect(migrationName("drizzle/20261118093000_init/migration.sql")).toBe("20261118093000_init");
});

test("media types follow the extension, and an unknown one is plain bytes", () => {
  expect(mediaType("index.html")).toBe("text/html; charset=utf-8");
  expect(mediaType("assets/App.CSS")).toBe("text/css; charset=utf-8");
  expect(mediaType("migrations/0000_init.sql")).toBe("application/sql");
  expect(mediaType("LICENSE")).toBe("application/octet-stream");
  expect(mediaType("a.d/README")).toBe("application/octet-stream");
});

test("a build's dot paths are published; only this CLI's own inputs are left out", async () => {
  const root = await mkdtemp(join(tmpdir(), "bricole-"));
  try {
    await Bun.write(join(root, "bricole.json"), JSON.stringify({ entry: "index.html" }));
    await Bun.write(join(root, "index.html"), "<!doctype html><title>Fictional</title>");
    await Bun.write(join(root, ".well-known/assetlinks.json"), "[]");
    await Bun.write(join(root, ".nojekyll"), "");
    const { manifest } = await buildBundle(join(root, "bricole.json"), root);
    expect(manifest.files.map((file) => file.path)).toEqual([
      ".nojekyll",
      ".well-known/assetlinks.json",
      "index.html",
    ]);
  } finally {
    await rm(root, { recursive: true });
  }
});

test("bricole.json's listing request is carried, and a filter the host refuses fails the build", async () => {
  const root = await mkdtemp(join(tmpdir(), "bricole-"));
  try {
    await Bun.write(join(root, "index.html"), "<!doctype html><title>Fictional</title>");
    const config = (listing: unknown) =>
      Bun.write(join(root, "bricole.json"), JSON.stringify({ entry: "index.html", listing }));
    await config({ property: ["project=Apollo"] });
    const { manifest } = await buildBundle(join(root, "bricole.json"), root);
    expect(manifest.listing).toEqual({ property: ["project=Apollo"] });
    await config({ property: ["Not a filter"] });
    await expect(buildBundle(join(root, "bricole.json"), root)).rejects.toThrow(
      "listing.property.0",
    );
    await config({ property: [], everything: true });
    await expect(buildBundle(join(root, "bricole.json"), root)).rejects.toThrow("listing");
  } finally {
    await rm(root, { recursive: true });
  }
});

test("bricole.json's base is carried, and a based bundle that names its own entry fails the build", async () => {
  const root = await mkdtemp(join(tmpdir(), "bricole-"));
  try {
    await Bun.write(join(root, "content/notes.md"), "# Fictional notes");
    const base = BaseRef.parse({ artifact: "art_abcdefghijklmnopqrstuvwxyz", channel: "stable" });
    await Bun.write(join(root, "bricole.json"), JSON.stringify({ base }));
    const { manifest } = await buildBundle(join(root, "bricole.json"), root);
    expect(manifest.base).toEqual(base);
    expect(manifest.entry).toBeUndefined();
    await Bun.write(
      join(root, "bricole.json"),
      JSON.stringify({ base, entry: "content/notes.md" }),
    );
    // bricole.json alone says a based bundle may not name an entry: a bad file, exit 2.
    const based = await refused(buildBundle(join(root, "bricole.json"), root));
    expect(based.failure.exit).toBe(2);
    expect(based.message).toContain("entry: ");
  } finally {
    await rm(root, { recursive: true });
  }
});

/** The CliError a build stops with. */
const refused = (build: Promise<unknown>) =>
  build.then(
    () => {
      throw new Error("The bundle built.");
    },
    (error: unknown) => {
      if (!(error instanceof CliError)) throw error;
      return error;
    },
  );

test("a malformed bricole.json exits 2, and a token-shaped path is never quoted", async () => {
  const root = await mkdtemp(join(tmpdir(), "bricole-"));
  try {
    await Bun.write(join(root, "dist/index.html"), "<p>Fictional</p>");
    await Bun.write(join(root, "bricole.json"), JSON.stringify({ entry: 3 }));
    expect(
      (await refused(buildBundle(join(root, "bricole.json"), join(root, "dist")))).failure.exit,
    ).toBe(2);
    const marker = `pat_${"F".repeat(43)}`;
    const missing = await refused(buildBundle(join(root, `${marker}.json`), root));
    expect(missing.failure.exit).toBe(2);
    expect(`${missing.message} ${missing.failure.try}`).not.toContain("FFFFFFFF");
    // The Try line runs as printed: the help, which names every field, not a placeholder path.
    const elsewhere = await refused(buildBundle("bricole.json", join(root, "nowhere")));
    expect(elsewhere.message).toContain('{"entry": "index.html"}');
    expect(elsewhere.failure).toMatchObject({
      code: "missing-config",
      try: "bunx bricole publish --help",
      exit: 2,
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

/** A folder holding one page, and the bricole.json `config` beside it; returns its path. */
async function folderWith(config: unknown): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "bricole-"));
  await Bun.write(join(root, "index.html"), "<!doctype html><title>Fictional</title>");
  await Bun.write(join(root, "bricole.json"), JSON.stringify(config));
  return root;
}

test("$schema is accepted for an editor and never sent", async () => {
  const root = await folderWith({
    $schema: "./node_modules/@bricole/cli/schema/bricole-1.json",
    entry: "index.html",
  });
  try {
    const { manifest } = await buildBundle(join(root, "bricole.json"), root);
    expect(Object.keys(manifest)).toEqual(["files", "entry"]);
  } finally {
    await rm(root, { recursive: true });
  }
});

test("a bad bricole.json is refused once, exit 2, naming every fault by its field path", async () => {
  const root = await folderWith({
    entry: 3,
    server: { main: "server.js", compatibilityDate: "next spring", port: 8080 },
    bindings: ["db"],
    migrations: ["drizzle/0000_init.sql"],
    tools: "dist/tools.json",
    colour: "teal",
  });
  try {
    const error = await refused(buildBundle(join(root, "bricole.json"), root));
    expect(error.failure).toMatchObject({ try: "bunx bricole publish --help", exit: 2 });
    expect(error.message).toStartWith(`${join(root, "bricole.json")} has 6 faults: `);
    for (const path of [
      "entry: ",
      "server.compatibilityDate: ",
      "server.port: ",
      "bindings.0: ",
      "colour: ",
      "tools: ",
    ])
      expect(error.message).toContain(path);
    // Whether migrations have their database binding cannot be judged while bindings is malformed.
    expect(error.message).not.toContain("migrations: ");
  } finally {
    await rm(root, { recursive: true });
  }
});

test("a fault quoting a token-shaped key or value never prints it", async () => {
  const marker = `pat_${"F".repeat(43)}`;
  const root = await folderWith({ entry: "index.html", [marker]: true, preview: `${marker}.png` });
  try {
    const error = await refused(buildBundle(join(root, "bricole.json"), root));
    expect(error.failure.exit).toBe(2);
    expect(error.message).not.toContain("FFFFFFFF");
  } finally {
    await rm(root, { recursive: true });
  }
});

test("a bricole.json without entry, server or base is a bad file, named in one step", async () => {
  const root = await folderWith({ preview: "index.html" });
  try {
    const error = await refused(buildBundle(join(root, "bricole.json"), root));
    expect(error.message).toBe(
      `${join(root, "bricole.json")} has one fault: entry: missing; name the page served at /, such as "index.html", or set server.`,
    );
    expect(error.failure).toMatchObject({ try: "bunx bricole publish --help", exit: 2 });
  } finally {
    await rm(root, { recursive: true });
  }
});

test("a URL- or token-shaped key is hidden whole and keeps its colon", async () => {
  const root = await folderWith({
    entry: "index.html",
    "https://reader:sample@example.invalid/?key=sample": 1,
    pat_fictional: 1,
  });
  try {
    const error = await refused(buildBundle(join(root, "bricole.json"), root));
    expect(error.message).toBe(
      `${join(root, "bricole.json")} has 2 faults: (hidden): unknown field; (hidden): unknown field.`,
    );
  } finally {
    await rm(root, { recursive: true });
  }
});

test("faults between fields are named with the schema's, exit 2, skipping a rule a malformed field decides", async () => {
  const together = await folderWith({ entry: "index.html", bindings: ["files"], unexpected: 1 });
  const malformed = await folderWith({ bindings: "database", migrations: ["drizzle/0000.sql"] });
  try {
    const first = await refused(buildBundle(join(together, "bricole.json"), together));
    expect(first.failure.exit).toBe(2);
    expect(first.message).toContain("unexpected: unknown field");
    expect(first.message).toContain("bindings: ");
    const second = await refused(buildBundle(join(malformed, "bricole.json"), malformed));
    expect(second.failure.exit).toBe(2);
    expect(second.message).toContain("bindings: ");
    expect(second.message).toContain("entry: ");
    expect(second.message).not.toContain("migrations: ");
  } finally {
    await rm(together, { recursive: true });
    await rm(malformed, { recursive: true });
  }
});

test("a folder holding secrets, a repository or installs is refused before anything is read into a bundle", async () => {
  const root = await folderWith({ entry: "index.html" });
  try {
    await Bun.write(join(root, ".env.local"), "FICTIONAL=1");
    await Bun.write(join(root, "node_modules/left-pad/index.js"), "export {}");
    await Bun.write(join(root, ".git/config"), "[core]");
    const error = await refused(buildBundle(join(root, "bricole.json"), root));
    expect(error.failure).toMatchObject({
      code: "not-a-build",
      try: "bunx bricole publish --help",
      exit: 2,
    });
    expect(error.message).toBe(
      `${root} holds .env.local, .git/ and node_modules/: everything in the folder you publish is published and served to its readers, so publish the build folder instead.`,
    );
  } finally {
    await rm(root, { recursive: true });
  }
});

test("the CLI's own .bricole/ link folder is never published; other dot paths are", async () => {
  const root = await folderWith({ entry: "index.html" });
  try {
    await Bun.write(join(root, ".bricole/artifact.json"), "{}");
    await Bun.write(join(root, ".well-known/x"), "fictional");
    const { manifest } = await buildBundle(join(root, "bricole.json"), root);
    expect(manifest.files.map((file) => file.path)).toEqual([".well-known/x", "index.html"]);
  } finally {
    await rm(root, { recursive: true });
  }
});
