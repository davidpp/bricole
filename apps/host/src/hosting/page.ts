import { listPageSize } from "@bricole/protocol";
import { z } from "zod";

export const pageLimit = z.coerce
  .number()
  .int()
  .min(1)
  .max(listPageSize.max)
  .default(listPageSize.default);

/** Unknown and repeated parameters are refused, so a misspelled cursor never restarts a traversal. */
export function pageQuery<T>(url: URL, schema: z.ZodType<T>): T | undefined {
  const entries = [...url.searchParams];
  const fields = Object.fromEntries(entries);
  const query = schema.safeParse(fields);
  return query.success && Object.keys(fields).length === entries.length ? query.data : undefined;
}

/** Takes a read of up to limit + 1 rows: the extra row only says that another page follows. */
export function toPage<T>(
  rows: readonly T[],
  limit: number,
  cursorOf: (last: T) => string,
): { items: T[]; nextCursor: string | null } {
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  return { items, nextCursor: rows.length > limit && last !== undefined ? cursorOf(last) : null };
}
