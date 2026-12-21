import { app } from "./edge/app";

export { HostRegistry } from "./hosting/registry-object";
export { ArtifactObject as Artifact } from "./object/artifact-object";
export { DirectoryObject as Directory } from "./object/directory/directory-object";

export default app satisfies ExportedHandler<Env>;
