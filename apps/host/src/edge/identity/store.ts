import type { DirectoryObject } from "../../object/directory/directory-object";

/** The identity directory singleton. Every lookup goes to it; nothing is cached here. */
export function directory(env: Env): DurableObjectStub<DirectoryObject> {
  return env.DIRECTORY.get(env.DIRECTORY.idFromName("directory"));
}
