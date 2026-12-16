import type { ActorId } from "@bricole/protocol";

// Rows come back as SQLite holds them; create-keys.ts parses them.

/** `{artifact}` this actor's request key reserved, if it reserved one. */
export function selectCreateKey(
  sql: SqlStorage,
  actor: ActorId,
  requestKey: string,
): Record<string, SqlStorageValue> | undefined {
  const row = sql
    .exec("SELECT artifact FROM create_keys WHERE actor = ? AND request_key = ?", actor, requestKey)
    .next();
  return row.done ? undefined : row.value;
}
