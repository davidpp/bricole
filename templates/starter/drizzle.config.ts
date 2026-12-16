import type { Config } from "drizzle-kit";

// drizzle-kit only writes SQL here. The platform applies the files listed in bricole.json, in that
// order; Drizzle's own migrator never runs.
export default {
  dialect: "sqlite",
  schema: "./src/schema.ts",
  out: "./drizzle",
} satisfies Config;
