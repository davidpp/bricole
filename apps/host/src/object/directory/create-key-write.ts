import type { ActorId, ArtifactId } from "@bricole/protocol";

export function insertCreateKey(
  sql: SqlStorage,
  actor: ActorId,
  requestKey: string,
  artifact: ArtifactId,
  reservedAt: string,
): void {
  sql.exec(
    "INSERT INTO create_keys (actor, request_key, artifact, reserved_at) VALUES (?, ?, ?, ?)",
    actor,
    requestKey,
    artifact,
    reservedAt,
  );
}
