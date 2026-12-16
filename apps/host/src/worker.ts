import { app } from "./edge/app";

export { ArtifactObject as Artifact } from "./object/artifact-object";
export { DirectoryObject as Directory } from "./object/directory/directory-object";

export default app satisfies ExportedHandler<Env>;
