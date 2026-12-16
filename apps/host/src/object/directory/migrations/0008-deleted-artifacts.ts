// A terminal listing event also wins over out-of-order deliveries for artifacts not yet indexed.
export const deletedArtifacts = `CREATE TABLE deleted_artifacts (id TEXT PRIMARY KEY);`;
