import { afterAll, describe, expect, test } from "bun:test";
import type { ArtifactRevision } from "@bricole/protocol";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  branchesOf,
  discover,
  holdsRecord,
  inlineProblems,
  judgeLog,
  limitsReadProblems,
  mismatch,
  notBuildable,
  parseLog,
  previewProblems,
  rpcAnswer,
  seededRecord,
  uncovered,
  type PushLog,
  type Template,
} from "./proof";

// Fictional templates only: the proof names none of the repository's, and neither do its tests.

const roots: string[] = [];
afterAll(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true });
});

async function tree(files: Record<string, unknown>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "proof-test-"));
  roots.push(root);
  for (const [path, content] of Object.entries(files)) {
    await mkdir(join(root, path, ".."), { recursive: true });
    await Bun.write(join(root, path), JSON.stringify(content));
  }
  return root;
}

describe("discover", () => {
  test("a template is a workspace with a template.json; its words, build, tool, seed, visit and base are read", async () => {
    const root = await tree({
      "templates/meal-plan/package.json": { scripts: { build: "bun build.ts" } },
      "templates/meal-plan/template.json": {
        vocabulary: ["recipe", "PantryItem"],
        proof: {
          tool: "read_recipes",
          seed: "save_recipes",
          visit: "/api/recipes",
          base: { channel: "stable", holds: ["Pancakes"], answers: { recipes: [{ id: "r1" }] } },
        },
        seed: { path: "seed/recipes.json" },
      },
      "templates/notes/package.json": { scripts: { typecheck: "tsc" } },
      "templates/notes/template.json": { name: "notes" },
      // Not a workspace: copied source with no package.json is not built or published.
      "templates/scaffold-only/template.json": { name: "scaffold-only" },
      // Not a template: a workspace without a template.json.
      "templates/helpers/package.json": {},
    });
    expect(await discover(root)).toEqual([
      {
        dir: "meal-plan",
        words: ["meal", "plan", "recipe", "pantry", "item"],
        buildable: true,
        tool: "read_recipes",
        seed: { tool: "save_recipes", path: "seed/recipes.json" },
        visit: "/api/recipes",
        base: { channel: "stable", holds: ["Pancakes"], answers: { recipes: [{ id: "r1" }] } },
      },
      {
        dir: "notes",
        words: ["notes"],
        buildable: false,
        tool: undefined,
        seed: undefined,
        visit: "/",
        base: undefined,
      },
    ]);
  });

  test.each([
    ["no holds", { tool: "read", base: { channel: "stable" } }, "holds must be a non-empty list"],
    ["empty holds", { tool: "read", base: { channel: "stable", holds: [] } }, "holds must"],
    ["holds not strings", { tool: "read", base: { channel: "stable", holds: [1] } }, "holds must"],
    [
      "empty string in holds",
      { tool: "read", base: { channel: "stable", holds: ["x", ""] } },
      "none empty",
    ],
    ["no tool", { base: { channel: "stable", holds: ["x"] } }, "needs proof.tool"],
    ["no channel", { tool: "read", base: { holds: ["x"] } }, "names no release channel"],
    [
      "answers a list",
      { tool: "read", base: { channel: "stable", holds: ["x"], answers: [] } },
      "answers must",
    ],
  ])("a base with %s fails discovery", async (_, proof, message) => {
    const root = await tree({
      "templates/meal-plan/package.json": {},
      "templates/meal-plan/template.json": { proof },
    });
    await expect(discover(root)).rejects.toThrow(message);
  });

  test("a tree without templates/ has none", async () => {
    expect(await discover(await tree({ "package.json": {} }))).toEqual([]);
  });
});

const sample: Template = {
  dir: "meal-plan",
  words: ["meal", "plan", "recipe"],
  buildable: true,
  tool: undefined,
  seed: undefined,
  visit: "/",
  base: undefined,
};

function request(
  overrides: Partial<PushLog["requests"][number]> = {},
): PushLog["requests"][number] {
  return {
    operation: "createArtifact",
    method: "POST",
    path: "/api/artifacts",
    status: 201,
    headers: ["Content-Type"],
    fields: ["title", "manifest.files[].path", "manifest.entry", "content.*.utf8", "requestKey"],
    ...overrides,
  };
}

describe("parseLog", () => {
  test("reads the CLI's --json object", () => {
    const log = { artifact: "art_x", revision: 1, requests: [request()] };
    expect(parseLog(JSON.stringify(log))).toEqual(log);
  });

  test("a failed publish's {artifact?, error, requests} is reported with its error", () => {
    const failed = {
      artifact: "art_x",
      error: { code: "stale-revision", message: "Read again.", status: 409 },
      requests: [],
    };
    expect(parseLog(JSON.stringify(failed))).toBe(
      'bricole failed: {"code":"stale-revision","message":"Read again.","status":409}',
    );
  });

  test("says why output is not a log", () => {
    expect(parseLog("Published r1")).toBe("bricole --json did not print one JSON object.");
    expect(parseLog(JSON.stringify({ artifact: "art_x" }))).toContain(
      "{artifact, revision, requests}",
    );
    expect(
      parseLog(
        JSON.stringify({ artifact: "art_x", revision: 1, requests: [{ operation: "read" }] }),
      ),
    ).toContain("lacks operation");
  });
});

describe("judgeLog", () => {
  test("a one-request create through the public operations passes", () => {
    expect(judgeLog({ artifact: "art_x", revision: 1, requests: [request()] }, sample)).toEqual([]);
  });

  test("the publish loop's 422, an upload and a second publish pass", () => {
    const requests = [
      request({
        operation: "read",
        method: "GET",
        path: "/api/artifacts/art_x",
        status: 200,
        fields: [],
      }),
      request({ operation: "publish", method: "PUT", path: "/api/artifacts/art_x", status: 422 }),
      request({
        operation: "uploadBlob",
        method: "PUT",
        path: "/api/artifacts/art_x/blobs/sha256:ab",
        status: 201,
        fields: [],
      }),
      request({ operation: "publish", method: "PUT", path: "/api/artifacts/art_x", status: 200 }),
    ];
    expect(judgeLog({ artifact: "art_x", revision: 2, requests }, sample)).toEqual([]);
  });

  test("an operation outside the five a publish needs fails", () => {
    const requests = [
      request({
        operation: "grant",
        method: "PUT",
        path: "/api/artifacts/art_x/people/act_y",
        status: 200,
      }),
    ];
    expect(judgeLog({ artifact: "art_x", revision: 1, requests }, sample)).toEqual([
      "PUT /api/artifacts/art_x/people/act_y: grant is not one of describe, createArtifact, read, uploadBlob, publish.",
    ]);
  });

  test("a header, field or path naming the template fails, in any case style", () => {
    const requests = [
      request({
        headers: ["Content-Type", "X-Meal-Plan"],
        fields: ["title", "manifest.recipeKind"],
      }),
      request({ path: "/api/recipe/art_x" }),
    ];
    expect(judgeLog({ artifact: "art_x", revision: 1, requests }, sample)).toEqual([
      "POST /api/artifacts: the header X-Meal-Plan names the template (meal).",
      "POST /api/artifacts: the field manifest.recipeKind names the template (recipe).",
      "POST /api/recipe/art_x: the path /api/recipe/art_x names the template (recipe).",
    ]);
  });

  test("a title or a file path is the app's content and is not judged", () => {
    const requests = [request({ fields: ["title", "manifest.files[].path"] })];
    expect(judgeLog({ artifact: "art_x", revision: 1, requests }, sample)).toEqual([]);
  });

  test("a failed request and an empty log fail", () => {
    expect(
      judgeLog({ artifact: "art_x", revision: 1, requests: [request({ status: 409 })] }, sample),
    ).toEqual(["POST /api/artifacts: answered 409."]);
    // 422 is missing-content only on a create or a publish; an upload answering it failed.
    const upload = request({
      operation: "uploadBlob",
      method: "PUT",
      path: "/api/artifacts/art_x/blobs/sha256:ab",
      status: 422,
      fields: [],
    });
    expect(judgeLog({ artifact: "art_x", revision: 1, requests: [upload] }, sample)).toEqual([
      "PUT /api/artifacts/art_x/blobs/sha256:ab: answered 422.",
    ]);
    const unanswered = request({ status: null });
    expect(judgeLog({ artifact: "art_x", revision: 1, requests: [unanswered] }, sample)).toEqual([
      "POST /api/artifacts: got no answer.",
    ]);
    expect(judgeLog({ artifact: "art_x", revision: 1, requests: [] }, sample)).toEqual([
      "The publish made no request.",
    ]);
  });
});

/** A head with only the manifest fields coverage reads. */
function head(manifest: Partial<ArtifactRevision["manifest"]>): ArtifactRevision {
  return { manifest: { files: [], ...manifest } } as unknown as ArtifactRevision;
}

describe("coverage", () => {
  test("a static head and a server head with every binding cover every branch between them", () => {
    const page = head({ entry: "index.html" });
    const app = head({
      server: { main: "server/index.js", modules: [], compatibilityDate: "2026-11-18" },
      bindings: ["database", "live"],
      mcp: true,
    });
    expect(branchesOf(page)).toEqual(["static head"]);
    expect(branchesOf(app)).toEqual(["server head", "database", "live", "mcp"]);
    expect(uncovered([page, app])).toEqual([]);
  });

  test("one static head leaves the server branches uncovered", () => {
    expect(uncovered([head({ entry: "index.html" })])).toEqual([
      "server head",
      "database",
      "live",
      "mcp",
    ]);
  });
});

describe("notBuildable", () => {
  test("every template must have a build script; none is exempt", () => {
    const parked: Template = { ...sample, dir: "notes", buildable: false };
    expect(notBuildable([sample, parked])).toEqual([
      "notes: its package.json has no build script, so it cannot be published.",
    ]);
    expect(notBuildable([sample])).toEqual([]);
  });
});

/** One file of a manifest, as a read answers it. */
function file(size: number): ArtifactRevision["manifest"]["files"][number] {
  return {
    path: "index.html",
    digest: "sha256:ab",
    size,
    type: "text/html; charset=utf-8",
  } as ArtifactRevision["manifest"]["files"][number];
}

/** A text/event-stream response of these chunks, left open unless `close`. */
function sse(chunks: string[], close = true): Response {
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
        if (close) controller.close();
      },
    }),
    { headers: { "Content-Type": "text/event-stream" } },
  );
}

describe("limitsReadProblems", () => {
  const read = request({
    operation: "describe",
    method: "GET",
    path: "/api",
    headers: [],
    fields: [],
  });
  const log = (...requests: ReturnType<typeof request>[]) => ({
    artifact: "art_x",
    revision: 1,
    requests,
  });

  test("one GET /api with no credential, first, passes", () => {
    expect(limitsReadProblems(log(read, request()))).toEqual([]);
  });

  test("a push that does not begin with it, sends a credential there or reads it twice fails", () => {
    expect(limitsReadProblems(log(request(), read))).toEqual([
      "The push began with POST /api/artifacts, not GET /api.",
    ]);
    expect(limitsReadProblems(log({ ...read, headers: ["Authorization"] }, request()))).toEqual([
      "GET /api sent Authorization; it needs no credential.",
    ]);
    expect(limitsReadProblems(log(read, read, request()))).toEqual([
      "The push read GET /api 2 times, not once.",
    ]);
  });
});

describe("inlineProblems", () => {
  const inline = 4 * 1024 * 1024;
  const create = request();
  const loop = [
    request({ operation: "createArtifact", status: 201 }),
    request({ operation: "publish", method: "PUT", path: "/api/artifacts/art_x", status: 422 }),
    request({
      operation: "uploadBlob",
      method: "PUT",
      path: "/api/artifacts/art_x/blobs/sha256:ab",
      status: 201,
    }),
    request({ operation: "publish", method: "PUT", path: "/api/artifacts/art_x", status: 200 }),
  ];

  test("a static build within 4 MiB is created in exactly one request", () => {
    const small = head({ files: [file(26_733)], entry: "index.html" });
    expect(
      inlineProblems({ artifact: "art_x", revision: 1, requests: [create] }, small, inline),
    ).toEqual([]);
    expect(
      inlineProblems({ artifact: "art_x", revision: 2, requests: loop }, small, inline),
    ).toEqual([
      "A static build within 4 MiB is created in one request; this push made 4 (createArtifact, publish, uploadBlob, publish).",
    ]);
  });

  test("the CLI's read of the host's limits is not a write, and the host's inlineBytes decides", () => {
    const small = head({ files: [file(26_733)], entry: "index.html" });
    const read = request({ operation: "describe", method: "GET", path: "/api", status: 200 });
    expect(
      inlineProblems({ artifact: "art_x", revision: 1, requests: [read, create] }, small, inline),
    ).toEqual([]);
    // A host that lowered inlineBytes below the build sends it through the publish loop.
    expect(
      inlineProblems({ artifact: "art_x", revision: 2, requests: [read, ...loop] }, small, 1024),
    ).toEqual([]);
    expect(
      inlineProblems(
        { artifact: "art_x", revision: 2, requests: [read, ...loop] },
        small,
        64 * 1024,
      ),
    ).toEqual([
      "A static build within 64 KiB is created in one request; this push made 4 (createArtifact, publish, uploadBlob, publish).",
    ]);
  });

  test("a larger build or a server build may take the publish loop", () => {
    const large = head({ files: [file(5 * 1024 * 1024)], entry: "index.html" });
    const server = head({
      files: [file(10)],
      server: { main: "server/index.js", modules: [], compatibilityDate: "2026-11-18" },
    });
    expect(
      inlineProblems({ artifact: "art_x", revision: 2, requests: loop }, large, inline),
    ).toEqual([]);
    expect(
      inlineProblems({ artifact: "art_x", revision: 2, requests: loop }, server, inline),
    ).toEqual([]);
  });
});

describe("previewProblems", () => {
  const cover = {
    path: "cover.webp",
    digest: "sha256:cd",
    size: 2048,
    type: "image/webp",
  } as ArtifactRevision["manifest"]["files"][number];

  test("a head whose preview is one of its files passes", () => {
    expect(previewProblems(head({ files: [file(10), cover], preview: "cover.webp" }))).toEqual([]);
  });

  test("a head with no preview, or one naming a file it lacks, is refused", () => {
    expect(previewProblems(head({ files: [file(10)] }))).toEqual([
      "The head names no preview; bricole.json names the template's cover as preview.",
    ]);
    expect(previewProblems(head({ files: [file(10)], preview: "cover.webp" }))).toEqual([
      "The head's preview cover.webp is not one of its files.",
    ]);
  });
});

describe("rpcAnswer", () => {
  test("a JSON body answers its id", async () => {
    const body = Response.json({ jsonrpc: "2.0", id: 2, result: { ok: true } });
    expect(await rpcAnswer(body, 2, 1000)).toEqual({ jsonrpc: "2.0", id: 2, result: { ok: true } });
  });

  test("an event stream is read until the event with the matching id, across chunks", async () => {
    const stream = sse(
      [
        'event: message\ndata: {"jsonrpc":"2.0","method":"notifications/progress"}\n\n',
        'event: message\ndata: {"jsonrpc":"2.0","id":2,',
        '"result":{"ok":true}}\n\n',
      ],
      false,
    );
    expect(await rpcAnswer(stream, 2, 1000)).toEqual({
      jsonrpc: "2.0",
      id: 2,
      result: { ok: true },
    });
  });

  test("a stream that never answers the id fails at the deadline", async () => {
    const stream = sse(['data: {"jsonrpc":"2.0","id":1,"result":{}}\n\n'], false);
    await expect(rpcAnswer(stream, 2, 50)).rejects.toThrow("No answer to request 2 within 50 ms.");
  });

  test("a stream that ends without the id answers nothing", async () => {
    expect(
      await rpcAnswer(sse(['data: {"jsonrpc":"2.0","id":1,"result":{}}\n\n']), 2, 1000),
    ).toBeUndefined();
  });
});

describe("the visitor's read", () => {
  test("a seed's first record is its first list's first object, public fields only", () => {
    expect(
      seededRecord({
        recipes: [
          { key: "soup", title: "Leek soup", serves: 4, vegan: true, tags: ["winter"] },
          { key: "bread", title: "Rye bread" },
        ],
      }),
    ).toEqual({ key: "soup", title: "Leek soup", serves: 4, vegan: true });
    expect(seededRecord({ recipes: [] })).toBeUndefined();
    expect(seededRecord([{ key: "soup" }])).toBeUndefined();
  });

  test("a body holds the record when some object in it has every field unchanged", () => {
    const fields = { key: "soup", title: "Leek soup" };
    expect(holdsRecord({ recipes: [{ ...fields, assigned: false }] }, fields)).toBe(true);
    expect(holdsRecord({ recipes: [{ key: "soup", title: "Leek" }] }, fields)).toBe(false);
    expect(holdsRecord({ recipes: [] }, fields)).toBe(false);
    expect(holdsRecord(undefined, fields)).toBe(false);
  });
});

describe("mismatch", () => {
  const tabs = {
    tabs: [
      { id: "plan", title: "Plan" },
      { id: "volunteers", title: "Volunteers" },
    ],
  };

  test("an answer holding the named keys, list for list, matches", () => {
    expect(
      mismatch(tabs, {
        rev: 3,
        tabs: [
          { id: "plan", title: "Plan", parent: null },
          { id: "volunteers", title: "Volunteers", parent: "plan" },
        ],
      }),
    ).toBeUndefined();
  });

  test("a word elsewhere in the answer does not stand for a missing tab", () => {
    expect(
      mismatch(tabs, { tabs: [{ id: "plan", title: "Plan" }], text: "the Volunteers tab" }),
    ).toBe(`tabs is [{"id":"plan","title":"Plan"}]`);
  });

  test("a differing value is named by its path", () => {
    expect(
      mismatch(tabs, {
        tabs: [
          { id: "plan", title: "Plan" },
          { id: "volunteers", title: "Helpers" },
        ],
      }),
    ).toBe(`tabs[1].title is "Helpers", not "Volunteers"`);
  });

  test("a missing answer fails", () => {
    expect(mismatch(tabs, undefined)).toBe("the answer is undefined");
  });
});
