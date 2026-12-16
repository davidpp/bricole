// Writes schema/config-1.json, the JSON Schema an editor reads through `$schema`, in the
// repository's format. The command itself parses with the Zod schema; a test holds the file equal
// to it.
import { join } from "node:path";
import { z } from "zod";
import { Config } from "./config";
import { spawnSync } from "./process";

export const schemaPath = join(import.meta.dir, "..", "schema", "config-1.json");

// The cross-field rules (superRefine) have no JSON Schema form; the command still enforces them.
export const jsonSchema = () => z.toJSONSchema(Config, { io: "input" });

if (import.meta.main) {
  await Bun.write(schemaPath, `${JSON.stringify(jsonSchema(), null, 2)}\n`);
  const format = spawnSync(["bun", "run", "format", schemaPath], {
    cwd: join(import.meta.dir, "..", "..", ".."),
  });
  if (format.exitCode !== 0) throw new Error(`oxfmt failed on ${schemaPath}`);
}
