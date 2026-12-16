import { PropertyDefinition, type ActorId, type Result } from "@bricole/protocol";
import { definitionConflict } from "../../domain/properties";
import { actingAs } from "./acting";
import type { Acting, CredentialEnded, NotPermitted } from "./rpc";

export function getProperty(sql: SqlStorage, key: string): PropertyDefinition | undefined {
  const row = sql
    .exec<{ definition: string }>("SELECT definition FROM property_definitions WHERE key = ?", key)
    .next();
  return row.done ? undefined : PropertyDefinition.parse(JSON.parse(row.value.definition));
}
export function definitions(sql: SqlStorage): PropertyDefinition[] {
  return sql
    .exec<{ definition: string }>("SELECT definition FROM property_definitions ORDER BY key")
    .toArray()
    .map((r) => PropertyDefinition.parse(JSON.parse(r.definition)));
}
export function defineProperty(
  storage: DurableObjectStorage,
  definition: PropertyDefinition,
  by: Acting,
): Result<
  PropertyDefinition,
  CredentialEnded | NotPermitted | { error: "property-conflict"; message: string }
> {
  return storage.transactionSync(() => {
    const sql = storage.sql,
      now = new Date().toISOString();
    const acting = actingAs(sql, by, "properties.define", now);
    if (!acting.ok) return acting;
    const conflict = definitionConflict(
      getProperty(sql, definition.key),
      definition,
      definitions(sql).filter((d) => d.key !== definition.key && !d.disabled).length,
    );
    if (conflict) return { ok: false, error: { error: "property-conflict", message: conflict } };
    sql.exec(
      "INSERT INTO property_definitions VALUES (?,?,?,?) ON CONFLICT(key) DO UPDATE SET definition=excluded.definition,updated_by=excluded.updated_by,updated_at=excluded.updated_at",
      definition.key,
      JSON.stringify(definition),
      acting.value,
      now,
    );
    return { ok: true, value: definition };
  });
}
export function listProperties(sql: SqlStorage, actor: ActorId) {
  const defs = definitions(sql);
  const valuesInUse = Object.fromEntries(
    defs
      .filter((d) => !d.options)
      .map((d) => [
        d.key,
        sql
          .exec<{ value: string }>(
            `SELECT min(p.value) AS value FROM artifact_properties p JOIN memberships m ON m.artifact=p.artifact WHERE m.actor=? AND m.role IS NOT NULL AND p.key=? GROUP BY p.folded ORDER BY count(*) DESC,p.folded LIMIT 100`,
            actor,
            d.key,
          )
          .toArray()
          .map((r) => r.value),
      ]),
  );
  return { definitions: defs, valuesInUse };
}
