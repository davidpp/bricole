// Bind the real local identity Worker for the mail and OIDC proofs.
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import base from "../host/wrangler.jsonc";

export async function proofHost(hostDir, work, identity) {
  const config = {
    ...base,
    main: join(hostDir, base.main),
    assets: { ...base.assets, directory: join(hostDir, base.assets.directory) },
    services: [{ binding: "IDENTITY", service: identity }],
  };
  const path = join(work, "host.json");
  await writeFile(path, JSON.stringify(config));
  return path;
}
