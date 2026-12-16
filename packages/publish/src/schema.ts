// Writes schema/bricole-1.json, the JSON Schema an editor reads through `$schema`, in the
// repository's format. The command itself parses with the Zod schema; a test holds the file equal
// to it. Only this script converts, so the conversion never runs in the CLI.
import { join } from "node:path";
import { z } from "zod";
import { Config } from "./config";

export const schemaPath = join(import.meta.dir, "..", "schema", "bricole-1.json");

// The rules between fields (entry unless server or base, migrations need database, tools need mcp)
// have no JSON Schema form; the command enforces them.
export const jsonSchema = () => z.toJSONSchema(Config, { io: "input" });

if (import.meta.main) {
  await Bun.write(schemaPath, `${JSON.stringify(jsonSchema(), null, 2)}\n`);
  const format = Bun.spawnSync(["bun", "run", "format", schemaPath], {
    cwd: join(import.meta.dir, "..", "..", ".."),
  });
  if (format.exitCode !== 0) throw new Error(`oxfmt failed on ${schemaPath}`);
}
