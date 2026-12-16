// Applied migration: its statements never change; its comments may. Append a new file to the list
// in migrate.ts instead.
// The base revision whose migration list supplied each file an instance applied, at
// publish or at a lazy advance. Null for an artifact's own migrations.
export const baseMigrations = "ALTER TABLE migration_history ADD COLUMN base_revision INTEGER";
