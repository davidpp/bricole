import { expect, test } from "bun:test";
import type { ObjectContext } from "../context";
import { chargeRun, type RunRefusal } from "../directory/quota";
import { runRefusal } from "./stored-admission";

// The admission every dispatch to app code asks first, against the directory's own ledger.

const defaults = { creates: null, publishes: null, uploadBytes: null, appRuns: 2 };

function host(managed: boolean, perMinute?: number, admit?: () => RunRefusal) {
  const rows = new Map<string, unknown>();
  const kv = {
    get: (key: string) => rows.get(key),
    put: (key: string, value: unknown) => rows.set(key, value),
    delete: (key: string) => rows.delete(key),
  } as unknown as DurableObjectStorage["kv"];
  const asked: string[] = [];
  const context = {
    env: managed ? { MANAGED_HOST_ID: "a".repeat(24) } : {},
    directory: {
      admitRun: async () => {
        asked.push("run");
        return admit ? admit() : chargeRun(kv, defaults, perMinute);
      },
    },
  } as unknown as ObjectContext;
  return { context, asked, rows };
}

test("a single host dispatches app code without asking the directory", async () => {
  const { context, asked } = host(false);
  expect(await runRefusal(context)).toBeUndefined();
  expect(asked).toEqual([]);
});

test("a managed workspace spends one run per dispatch and is refused when none is left", async () => {
  const { context, asked, rows } = host(true);
  expect(await runRefusal(context)).toBeUndefined();
  expect(await runRefusal(context)).toBeUndefined();
  const refused = await runRefusal(context);
  expect(refused).toBe("This workspace has reached its monthly app run limit.");
  expect(asked).toEqual(["run", "run", "run"]);
  // The refusal spent nothing, and a run touches no other counter.
  expect(rows.get("quota:usage")).toMatchObject({
    used: { creates: 0, publishes: 0, uploadBytes: 0, appRuns: 2 },
  });
});

test("a spent minute is named as one, without its limit", async () => {
  const { context, rows } = host(true, 0);
  expect(await runRefusal(context)).toBe(
    "This workspace has reached its per-minute app run limit.",
  );
  expect(rows.size).toBe(0);
});

test("a directory that cannot answer stops the dispatch instead of running uncounted", async () => {
  const { context } = host(true, undefined, () => {
    throw new Error("the directory is away");
  });
  expect(runRefusal(context)).rejects.toThrow("the directory is away");
});
