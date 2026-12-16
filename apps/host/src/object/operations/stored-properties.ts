import { ArtifactProperties } from "@bricole/protocol";
export function readProperties(sql: SqlStorage): ArtifactProperties {
  const result: ArtifactProperties = Object.create(null);
  for (const { key, value } of sql.exec<{ key: string; value: string }>(
    "SELECT key,value FROM properties ORDER BY key,position",
  ))
    (result[key] ??= []).push(value);
  return ArtifactProperties.parse(result);
}
export function propertiesVersion(sql: SqlStorage): number {
  return sql.exec<{ properties_version: number }>("SELECT properties_version FROM artifact").one()
    .properties_version;
}
