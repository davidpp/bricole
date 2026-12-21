import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readOperatorFile } from "../file";
import { starter } from "../init";
import { prepareSave } from "./save";

const kv = "fedcba9876543210fedcba9876543210";
const d1 = "00000000-0000-4000-8000-000000000000";

test("the operator file records each ID as it arrives, keeping comments, settings and permissions", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bricole-save-"));
  try {
    const path = join(dir, "bricole.jsonc");
    const source = await starter("email", path);
    await writeFile(path, source, { mode: 0o600 });
    const initial = await readOperatorFile(path, "check");
    const save = await prepareSave(path, source);
    await save("oauthKv", kv);
    const pinned = await readOperatorFile(path, "check");
    expect(pinned).toEqual({ ...initial, resources: { oauthKv: kv } });
    if (!pinned.identity.service) throw new Error("Missing identity service.");
    await save("database", d1);
    expect(await readOperatorFile(path, "check")).toEqual({
      ...pinned,
      identity: { ...pinned.identity, service: { ...pinned.identity.service, database: d1 } },
    });
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    const text = await readFile(path, "utf8");
    for (const line of source.split("\n"))
      if (line.trim().startsWith("//")) expect(text).toContain(line.trim());
  } finally {
    await rm(dir, { recursive: true });
  }
});

test("--save pins the Google D1 under tenancy without adding a single-host identity service", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bricole-save-"));
  try {
    const path = join(dir, "bricole.jsonc");
    const access = await starter("access", path);
    await writeFile(path, access);
    const base = await readOperatorFile(path, "check");
    const source = JSON.stringify({
      ...base,
      domains: { host: "control.example.org", apps: "example.com" },
      tenancy: {
        domain: "example.org",
        google: {
          service: { worker: "bricole-google", secret: { secret: "AUTH_SECRET" } },
          clientId: "fictional",
          clientSecret: { secret: "OIDC_CLIENT_SECRET" },
        },
      },
    });
    await writeFile(path, source);
    const save = await prepareSave(path, source);
    await save("oauthKv", kv);
    await save("database", d1);
    const saved = await readOperatorFile(path, "check");
    expect(saved.resources?.oauthKv).toBe(kv);
    expect(saved.tenancy?.google?.service.database).toBe(d1);
    expect(saved.identity).toEqual(base.identity);
  } finally {
    await rm(dir, { recursive: true });
  }
});

test("--save refuses links and keeps edits made while it waited for Cloudflare", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bricole-save-"));
  try {
    const path = join(dir, "bricole.jsonc");
    const link = join(dir, "link.jsonc");
    const source = await starter("access", path);
    await writeFile(path, source);
    await symlink(path, link);
    await expect(prepareSave(link, source)).rejects.toThrow("regular");
    const save = await prepareSave(path, source);
    const edited = source + "// Editing\n";
    await writeFile(path, edited);
    await expect(save("oauthKv", kv)).rejects.toThrow("add the printed ID");
    expect(await readFile(path, "utf8")).toBe(edited);
  } finally {
    await rm(dir, { recursive: true });
  }
});
