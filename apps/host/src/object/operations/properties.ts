import type {
  ArtifactProperties,
  PropertyChange,
  PropertyDefinition,
  Result,
} from "@bricole/protocol";
import { decideArtifact } from "../../domain/gate";
import { changeValues } from "../../domain/properties";
import type { ActorCaller, Denied } from "../rpc";
import { roleOf } from "./stored";
import { readProperties } from "./stored-properties";
import { attributionOf, recordFact } from "./stored-events";

export function setProperty(
  storage: DurableObjectStorage,
  caller: ActorCaller,
  definition: PropertyDefinition | undefined,
  change: PropertyChange,
): Result<ArtifactProperties, Denied | { error: "invalid-request"; message: string }> {
  const { sql } = storage;
  return storage.transactionSync(() => {
    const role = roleOf(sql, caller);
    const allowed = decideArtifact("properties.write", role, caller.credential, []);
    if (!allowed.ok) return allowed;
    if (!definition)
      return { ok: false, error: { error: "invalid-request", message: "Define the key first." } };
    const keyAllowed = decideArtifact(definition.setBy, role, caller.credential, []);
    if (!keyAllowed.ok) return keyAllowed;
    const properties = readProperties(sql);
    const current = Object.hasOwn(properties, definition.key)
      ? (properties[definition.key] ?? [])
      : [];
    const next = changeValues(definition, current, change);
    if (typeof next === "string")
      return { ok: false, error: { error: "invalid-request", message: next } };
    if (JSON.stringify(current) === JSON.stringify(next)) return { ok: true, value: properties };
    sql.exec("DELETE FROM properties WHERE key = ?", definition.key);
    next.forEach((value, position) =>
      sql.exec("INSERT INTO properties VALUES (?,?,?)", definition.key, value, position),
    );
    sql.exec("UPDATE artifact SET properties_version = properties_version + 1");
    recordFact(sql, attributionOf(caller), {
      type: "property.set",
      refs: {
        key: definition.key,
        ...(definition.options
          ? {
              added: next.filter((v) => !current.includes(v)),
              removed: current.filter((v) => !next.includes(v)),
            }
          : {}),
      },
    });
    return { ok: true, value: readProperties(sql) };
  });
}
