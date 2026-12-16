import { beforeEach, expect, test } from "bun:test";
import { ActorId, type OperationName } from "@bricole/protocol";
import { http } from "../http";
import { invoke } from ".";

// The four admission operations through the host's own HTTP app and the handler /mcp calls. The
// directory is the only binding they reach, so it answers the token lookup and records every other
// call: a refused caller must change nothing. The writes themselves run on SQLite in
// object/directory/admission.test.ts.

const origin = "https://host.example";
const blake = ActorId.parse(`act_${"b".repeat(26)}`);
const pat = `pat_${"t".repeat(43)}`;
const creator = { id: blake, label: "Blake Fictional", hostRole: "creator", canCreate: true };

let asked: string[];
const env = {
  DIRECTORY: {
    idFromName: () => ({}),
    get: () =>
      new Proxy(
        {},
        {
          get: (_target, name) =>
            name === "then"
              ? undefined
              : async () => {
                  asked.push(String(name));
                  return name === "actorForToken"
                    ? { ...creator, token: `tok_${"k".repeat(26)}` }
                    : undefined;
                },
        },
      ),
  },
} as unknown as Env;

beforeEach(() => {
  asked = [];
});

const calls: [string, string, string | undefined][] = [
  ["GET", "/api/host/admission", undefined],
  ["PUT", "/api/host/admission/mode", JSON.stringify({ mode: "open" })],
  ["POST", "/api/host/admission/entries", JSON.stringify({ entry: "@example.test" })],
  ["DELETE", "/api/host/admission/entries/sam%40example.test", undefined],
];

test.each(calls)(
  "a creator's %s %s is forbidden and reaches no admission",
  async (method, path, body) => {
    const answer = await http.request(
      `${origin}${path}`,
      {
        method,
        headers: {
          Authorization: `Bearer ${pat}`,
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        ...(body === undefined ? {} : { body }),
      },
      env,
    );
    expect(answer.status).toBe(403);
    expect(((await answer.json()) as { error: string }).error).toBe("forbidden");
    expect(asked).toEqual(["actorForToken"]);
  },
);

test("a delegated admin connection is insufficient_scope on every admission operation", async () => {
  const admin = { ...creator, hostRole: "admin" };
  const auth = {
    actor: admin,
    presented: "oauth",
    credential: {
      kind: "delegated",
      tokenScopes: ["bricole:read", "bricole:write", "bricole:share"],
      connectionScopes: ["bricole:read", "bricole:write", "bricole:share"],
    },
    source: { kind: "connection", id: `con_${"c".repeat(26)}` },
  } as never;
  const operations: [OperationName, Record<string, unknown>, unknown][] = [
    ["getAdmission", {}, undefined],
    ["setAdmissionMode", {}, { mode: "open" }],
    ["admitEmail", {}, { entry: "@example.test" }],
    ["removeAdmission", { entry: "@example.test" }, undefined],
  ];
  for (const [name, path, sent] of operations) {
    const answer = await invoke(
      name,
      { env: {} as Env, auth, url: new URL(`${origin}/`) },
      { path, query: {}, body: sent, expected: undefined },
    );
    expect(!answer.ok && answer.error.error).toBe("insufficient_scope");
  }
});
