import { expect, test } from "bun:test";
import { jsonSchema, schemaPath } from "./schema";

test("schema/config-1.json is the Zod schema's JSON Schema (bun run --filter @bricole/operator schema)", async () => {
  expect(await Bun.file(schemaPath).json()).toEqual(jsonSchema());
});
