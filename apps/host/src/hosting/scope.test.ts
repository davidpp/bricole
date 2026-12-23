import { expect, test } from "bun:test";
import { ArtifactId } from "@bricole/protocol";
import { artifactObject, artifactObjectId } from "../edge/dispatch";
import { directory } from "../edge/identity/store";
import { originalId } from "./promotion";
import { frameCookie } from "../edge/identity/frame-cookie";
import { artifactEnvironment, scopedName } from "./scope";

const host = "0123456789abcdef01234567";
const other = "f".repeat(24);
const id = ArtifactId.parse(`art_${"a".repeat(26)}`);
const base = ArtifactId.parse(`art_${"b".repeat(26)}`);
const name = `${host}:${id}`;

// The stub exposes its address; its opaque ID remains comparable even when the name is absent.
function objectId(address: string, named = true): DurableObjectId {
  return {
    ...(named ? { name: address } : {}),
    toString: () => `opaque:${address}`,
    equals: (candidate) => candidate.toString() === `opaque:${address}`,
  };
}

const namespace = { idFromName: objectId, get: (address: DurableObjectId) => ({ id: address }) };
const single = {
  ARTIFACTS: namespace,
  DIRECTORY: namespace,
  APPS_LABEL_SUFFIX: "-static",
} as unknown as Env;
const registryOnly = { ...single, HOST_REGISTRY: namespace } as unknown as Env;
const raw = { ...registryOnly, MANAGED_DOMAIN: "hosts.example" };

function state(address: DurableObjectId, kv = new Map<string, unknown>()) {
  return {
    id: address,
    storage: {
      kv: {
        get: (key: string) => kv.get(key),
        put: (key: string, value: unknown) => kv.set(key, value),
      },
    },
  } as unknown as DurableObjectState;
}

test("static hosts keep their original addresses, loader cache keys and storage", () => {
  expect(directory(single).id.name).toBe("directory");
  expect(artifactObject(single, id).id.name).toBe(id);
  expect(artifactObjectId(single, id)).toBe(objectId(id).toString());
  expect(scopedName(single, `${id}:code`)).toBe(`${id}:code`);
  const kv = new Map<string, unknown>();
  expect(artifactEnvironment(single, state(objectId(id), kv), id)).toBe(single);
  expect(artifactEnvironment(single, state(objectId(id, false), kv))).toBe(single);
  expect(kv.size).toBe(0);
});

test("each host has its own directory, artifact, analytics ID and loader key, independent of slug", () => {
  for (const scope of [host, other]) {
    const env = { ...raw, MANAGED_HOST_ID: scope };
    expect(directory(env).id.name).toBe(`${scope}:directory`);
    const object = artifactObject(env, id);
    expect(object.id.name).toBe(`${scope}:${id}`);
    expect(artifactObjectId({ ...env, HOST_DOMAIN: "new.hosts.example" }, id)).toBe(
      object.id.toString(),
    );
    expect(scopedName(env, `${id}:code`)).toBe(`${scope}:${id}:code`);
  }
});

test("unresolved or incomplete managed bindings never address a static object", () => {
  for (const env of [
    raw,
    { ...raw, MANAGED_DOMAIN: "", MANAGED_HOST_ID: host },
    { ...single, MANAGED_DOMAIN: "hosts.example" },
    registryOnly,
    { ...single, MANAGED_HOST_ID: host },
    { ...raw, MANAGED_HOST_ID: host.toUpperCase() },
    { ...raw, MANAGED_HOST_ID: host.slice(1) },
    { ...raw, MANAGED_HOST_ID: `${host}:other` },
  ]) {
    expect(() => directory(env)).toThrow();
    expect(() => artifactObject(env, id)).toThrow();
  }
});

test("a static artifact wake refuses managed limits and publishing policy", () => {
  const wake = state(objectId(id, false));
  for (const env of [
    { ...single, MANAGED_MONTHLY_QUOTA: "{}" },
    { ...single, MANAGED_APP_RUNS_PER_MINUTE: "1" },
    { ...single, MANAGED_PUBLIC_WEBSITES: "false" },
  ]) {
    expect(() => directory(env)).toThrow("Managed settings");
    expect(() => artifactEnvironment(env, wake)).toThrow("Managed settings");
  }
});

test("create binds the supervisor; a nameless wake recovers the directory, base and runtime origin", () => {
  const kv = new Map<string, unknown>();
  const created = artifactEnvironment(raw, state(objectId(name), kv), id);
  const awake = artifactEnvironment(raw, state(objectId(name, false), kv));
  for (const env of [created, awake]) {
    expect(env.MANAGED_HOST_ID).toBe(host);
    expect(env.APPS_LABEL_SUFFIX).toBe(`-${host}`);
    expect(directory(env).id.name).toBe(`${host}:directory`);
    expect(artifactObject(env, base).id.name).toBe(`${host}:${base}`);
  }
  expect(raw.MANAGED_HOST_ID).toBeUndefined();
  expect(raw.APPS_LABEL_SUFFIX).toBe("-static");
});

test("a missing, malformed, conflicting or transplanted name never selects a host", () => {
  const kv = new Map<string, unknown>();
  const unnamed = state(objectId(name, false), kv);
  expect(() => artifactEnvironment(raw, unnamed)).toThrow();
  expect(() => artifactEnvironment(raw, unnamed, id)).toThrow();
  for (const invalid of [
    id,
    `${host}:directory`,
    `${host}:${base}`,
    `${other}x:${id}`,
    `${host}:${id}:tail`,
  ])
    expect(() => artifactEnvironment(raw, state(objectId(invalid), kv), id)).toThrow();
  expect(kv.size).toBe(0);
  artifactEnvironment(raw, state(objectId(name), kv), id);
  for (const named of [true, false]) {
    expect(() => artifactEnvironment(raw, state(objectId(`${other}:${id}`, named), kv))).toThrow();
    expect(() => artifactEnvironment(single, state(objectId(name, named), kv))).toThrow();
  }
});

test("only the promoted original keeps its object addresses, app origins, frame cookies and loader keys", () => {
  const promoted = { ...raw, APPS_DOMAIN: "original.example", MANAGED_APPS_DOMAIN: "apps.example" };
  for (const env of [
    artifactEnvironment(promoted, state(objectId(id)), id),
    artifactEnvironment(promoted, state(objectId(id, false)), undefined, () => id),
    artifactEnvironment(promoted, state(objectId(id))),
  ]) {
    expect(env.MANAGED_HOST_ID).toBe(originalId);
    expect(directory(env).id.name).toBe("directory");
    expect(artifactObject(env, id).id.name).toBe(id);
    expect(scopedName(env, `${id}:code`)).toBe(`${id}:code`);
    expect(env.APPS_DOMAIN).toBe("original.example");
    expect(env.APPS_LABEL_SUFFIX).toBe("-static");
    expect(frameCookie(env)).toEqual(frameCookie(single));
  }
  expect(() =>
    artifactEnvironment(promoted, state(objectId(id, false)), undefined, () => undefined),
  ).toThrow("Missing or conflicting managed artifact address");
  const tenant = artifactEnvironment(promoted, state(objectId(name)), id);
  expect(tenant.APPS_DOMAIN).toBe("apps.example");
  expect(tenant.APPS_LABEL_SUFFIX).toBe(`-${host}`);
  expect(directory(tenant).id.name).toBe(`${host}:directory`);
  expect(frameCookie(tenant).sameSite).toBe("None");
  expect(() => artifactEnvironment(promoted, state(objectId(id)), base)).toThrow();
  expect(() =>
    artifactEnvironment(promoted, state(objectId(name, false)), undefined, () => id),
  ).toThrow();
  expect(() => artifactEnvironment(promoted, state(objectId(`${originalId}:${id}`)), id)).toThrow();
  expect(() =>
    artifactEnvironment(promoted, state(objectId(base, false)), undefined, () => id),
  ).toThrow();
  expect(() => directory({ ...single, MANAGED_APPS_DOMAIN: "apps.example" })).toThrow();
});
