import { pageErrorLimits } from "@bricole/protocol/constants";
import type { PageErrorReport } from "@bricole/protocol";
import { expect, test } from "bun:test";
import { described, errorsUrl, pageErrors, pagePath, withoutQueries } from "./page-errors";

// The reporter's bounds, on real thrown values. The SDK may not load the protocol's schemas, so the
// host's parse of these reports is checked on the local Worker, and the wiring to window and fetch
// in a browser.

function reporter(status = 204) {
  const sent: unknown[] = [];
  const reports = pageErrors(
    async (body) => {
      sent.push(JSON.parse(body));
      return { status };
    },
    () => "/settings",
  );
  return { sent, reports };
}

const thrown = (message: string) => {
  try {
    throw new TypeError(message);
  } catch (error) {
    return error;
  }
};

test("keeps what is thrown before the revision is known, then sends it against that revision", async () => {
  const { sent, reports } = reporter();
  reports.error({ error: thrown("settings is undefined") });
  reports.rejection({ reason: "the list could not load" });
  expect(sent).toEqual([]);
  reports.start(3);
  reports.start(9);
  await Bun.sleep(0);
  expect(sent).toHaveLength(2);
  const [error, rejection] = sent as PageErrorReport[];
  expect(error).toMatchObject({
    revision: 3,
    kind: "error",
    message: "TypeError: settings is undefined",
    path: "/settings",
  });
  expect(error?.stack?.split("\n")[0]).toMatch(/page-errors\.test\.ts/);
  expect(rejection).toEqual({
    revision: 3,
    kind: "rejection",
    message: "the list could not load",
    path: "/settings",
  } as PageErrorReport);
});

test("sends at most perLoad reports, each distinct report once", async () => {
  const { sent, reports } = reporter();
  reports.start(1);
  for (let n = 0; n < 3; n += 1) reports.error({ error: new Error("same frame, every frame") });
  for (let n = 0; n < 30; n += 1) reports.error({ error: new Error(`error ${n}`) });
  await Bun.sleep(0);
  expect(sent).toHaveLength(pageErrorLimits.perLoad);
  expect(sent.filter((body) => JSON.stringify(body).includes("same frame"))).toHaveLength(1);
});

test("stops for the rest of the load once access ends, and goes on after a bad report", async () => {
  for (const [status, after] of [
    [401, 1],
    [403, 1],
    [404, 1],
    [400, 2],
    [413, 2],
    [503, 2],
  ] as const) {
    const { sent, reports } = reporter(status);
    reports.start(1);
    reports.error({ error: new Error("first") });
    await Bun.sleep(0);
    reports.error({ error: new Error("second") });
    await Bun.sleep(0);
    expect([status, sent.length]).toEqual([status, after]);
  }
});

test("cuts a message and a stack to the host's limits", () => {
  const error = new RangeError("é😀".repeat(400));
  error.stack = [
    `RangeError: ${error.message}`,
    ...Array.from({ length: 20 }, (_, n) => `    at frame${n} (${"x".repeat(200)}.js:1:1)`),
  ].join("\n");
  const { message, stack } = described(error);
  expect(message.length).toBeLessThanOrEqual(pageErrorLimits.messageChars);
  expect(message.endsWith("…")).toBe(true);
  expect(stack?.stack.startsWith("at frame0")).toBe(true);
  expect(stack?.stack.split("\n").length).toBeLessThanOrEqual(pageErrorLimits.stackLines);
  expect(stack?.stack.length).toBeLessThanOrEqual(pageErrorLimits.stackChars);
});

test("names a rejected object's kind and never reads its contents", () => {
  const held = { email: "sam.rivera@example.com", token: "Bearer fictional-secret" };
  class FetchProblem {
    readonly authorization = "Bearer fictional-secret";
  }
  expect(described(held).message).toBe("(an object)");
  expect(described([held]).message).toBe("(an array)");
  expect(described(new FetchProblem()).message).toBe("(a FetchProblem)");
  expect(described(Object.create(null)).message).toBe("(an object)");
  expect(described(() => held).message).toBe("(a function)");
  for (const shown of [held, [held], new FetchProblem()])
    expect(described(shown).message).not.toMatch(/example\.com|secret/);
});

test("takes a primitive's text, cut to the host's limit", () => {
  expect(described(undefined).message).toBe("(undefined)");
  expect(described(null).message).toBe("(null)");
  expect(described(404).message).toBe("404");
  expect(described(false).message).toBe("false");
  expect(described("Script error.").message).toBe("Script error.");
  expect(described("x".repeat(900)).message.length).toBe(pageErrorLimits.messageChars);
});

test("every URL in a stack and a message loses its query and fragment, not its position", () => {
  const error = new Error(
    "Failed to load https://art-x.example/invite?code=fictional-code#step-2 for the page",
  );
  error.stack = [
    `Error: ${error.message}`,
    "    at load (https://art-x.example/assets/app.js?v=3&token=fictional:10:5)",
    "    at https://art-x.example/invite?code=fictional-code#top:2:1",
    "render@https://art-x.example/assets/app.js#frag:7:9",
    "    at https://art-x.example/assets/plain.js:1:2",
  ].join("\n");
  const { message, stack } = described(error);
  expect(message).toBe("Error: Failed to load https://art-x.example/invite for the page");
  expect(stack?.stack.split("\n")).toEqual([
    "at load (https://art-x.example/assets/app.js:10:5)",
    "at https://art-x.example/invite:2:1",
    "render@https://art-x.example/assets/app.js:7:9",
    "at https://art-x.example/assets/plain.js:1:2",
  ]);
  expect(withoutQueries("no address here?")).toBe("no address here?");
});

test("reports go to the page's own origin, whatever its base URL", () => {
  expect(errorsUrl("https://art-abc.apps.example")).toBe(
    "https://art-abc.apps.example/__bricole/errors",
  );
});

test("takes a path the host accepts, or none", () => {
  expect(pagePath("/settings/7")).toBe("/settings/7");
  expect(pagePath("//evil")).toBeUndefined();
});
