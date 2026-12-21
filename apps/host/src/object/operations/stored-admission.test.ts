import { expect, test } from "bun:test";
import type { ObjectContext } from "../context";
import { charge, type WriteAdmission } from "../directory/quota";
import { runRefusal } from "./stored-admission";

// The admission every dispatch to app code asks first, against the directory's own ledger.

const defaults = { creates: null, publishes: null, uploadBytes: null, appRuns: 2 };

function host(managed: boolean, admit?: (admission: WriteAdmission) => unknown) {
  const rows = new Map<string, unknown>();
  const kv = {
    get: (key: string) => rows.get(key),
    put: (key: string, value: unknown) => rows.set(key, value),
    delete: (key: string) => rows.delete(key),
  } as unknown as DurableObjectStorage["kv"];
  const asked: WriteAdmission[] = [];
  const context = {
    env: managed ? { MANAGED_HOST_ID: "a".repeat(24) } : {},
    directory: {
      admitWrite: async (admission: WriteAdmission) => {
        asked.push(admission);
        return admit ? admit(admission) : charge(kv, defaults, admission);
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
  expect(refused).toContain("monthly appRuns limit is 2");
  expect(refused).toContain("Ask the operator");
  expect(asked).toEqual(Array.from({ length: 3 }, () => ({ kind: "run", bytes: 0 })));
  // The refusal spent nothing, and a run touches no other counter.
  expect(rows.get("quota:usage")).toMatchObject({
    used: { creates: 0, publishes: 0, uploadBytes: 0, appRuns: 2 },
  });
});

test("a directory that cannot answer stops the dispatch instead of running uncounted", async () => {
  const { context } = host(true, () => {
    throw new Error("the directory is away");
  });
  expect(runRefusal(context)).rejects.toThrow("the directory is away");
});
