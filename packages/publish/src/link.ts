// The link: ./.bricole/artifact.json names the host and the artifact this folder
// publishes to, and the revision it last published, so a publish can tell that someone else
// published since (./guard). A link written before the revision was recorded has none. A first publish writes the host and a request key before it creates, so a retry
// after a lost answer sends the same key and gets the same artifact; the artifact replaces the key
// as soon as the host names it. It holds public identifiers only and belongs in the project's git.
import { ArtifactId, Revision } from "@bricole/protocol";
import { readFileSync } from "node:fs";
import { mkdir, rename, rm, rmdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { CliError, pasted, shown, usageError } from "./errors";

export const linkPath = ".bricole/artifact.json";

export type Link =
  | {
      readonly host: string;
      readonly artifact: ArtifactId;
      /** The revision this folder last published; absent in a link from before it was recorded. */
      readonly revision?: Revision;
    }
  /** A first publish that has not heard back from its create. */
  | { readonly host: string; readonly requestKey: string };

const invalid = () =>
  new CliError(
    `${linkPath} is not a link bricole can read: it holds {"host", "artifact", "revision"}. Fix it, or delete it to publish to a new artifact.`,
    { code: "invalid-link", try: `cat ${linkPath}`, exit: 1 },
  );

/** The link in the working directory, or undefined when there is none. */
export async function readLink(cwd = process.cwd()): Promise<Link | undefined> {
  const file = Bun.file(join(cwd, linkPath));
  if (!(await file.exists())) return undefined;
  let raw: unknown;
  try {
    raw = JSON.parse(await file.text());
  } catch {
    throw invalid();
  }
  if (typeof raw !== "object" || raw === null) throw invalid();
  const { host, artifact, revision, requestKey } = raw as Record<string, unknown>;
  if (typeof host !== "string" || !URL.canParse(host)) throw invalid();
  if (artifact !== undefined) {
    const id = ArtifactId.safeParse(artifact);
    if (!id.success) throw invalid();
    if (revision === undefined) return { host, artifact: id.data };
    const last = Revision.safeParse(revision);
    if (!last.success) throw invalid();
    return { host, artifact: id.data, revision: last.data };
  }
  if (typeof requestKey === "string" && requestKey.length > 0) return { host, requestKey };
  throw invalid();
}

/**
 * The artifact this folder is linked to on BRICOLE_URL's host, for a sentence that only offers a
 * command: undefined for no link, one that cannot be read, or one to another host, and never an
 * error of its own.
 */
export function linkedArtifact(
  cwd = process.cwd(),
  url = process.env["BRICOLE_URL"],
): ArtifactId | undefined {
  try {
    const raw = JSON.parse(readFileSync(join(cwd, linkPath), "utf8")) as Record<string, unknown>;
    if (url === undefined || new URL(String(raw["host"])).origin !== new URL(url).origin)
      return undefined;
    const id = ArtifactId.safeParse(raw["artifact"]);
    return id.success ? id.data : undefined;
  } catch {
    return undefined;
  }
}

const contents = (link: Link) => `${JSON.stringify(link, null, 2)}\n`;

/**
 * Claims the folder's first publish: writes the pending link only if there is no link yet, so of
 * two first publishes started together one creates and the other stops. False when another got
 * there first.
 */
export async function claimLink(link: Link, cwd = process.cwd()): Promise<boolean> {
  await mkdir(join(cwd, ".bricole"), { recursive: true });
  try {
    await writeFile(join(cwd, linkPath), contents(link), { flag: "wx" });
    return true;
  } catch (error) {
    if ((error as { code?: unknown }).code === "EEXIST") return false;
    throw error;
  }
}

/** Replaces the link in one step: a reader sees the old file or the new one, never half of one. */
export async function writeLink(link: Link, cwd = process.cwd()): Promise<void> {
  const temporary = join(cwd, `${linkPath}.${process.pid}.tmp`);
  await writeFile(temporary, contents(link));
  await rename(temporary, join(cwd, linkPath)).catch(async (error: unknown) => {
    await rm(temporary, { force: true });
    throw error;
  });
}

/** Removes a link and, if nothing else is in it, its folder. */
export async function removeLink(cwd = process.cwd()): Promise<void> {
  await rm(join(cwd, linkPath), { force: true });
  await rmdir(join(cwd, ".bricole")).catch(() => undefined);
}

/** Refuses a link to another host than BRICOLE_URL: a publish there would create by surprise. */
export function checkHost(link: Link, host: URL): void {
  const origin = new URL(link.host).origin;
  if (origin === host.origin) return;
  // The link's host is the file's, not the CLI's: one shaped like a token is never printed.
  const linked = shown(origin);
  throw new CliError(
    "artifact" in link
      ? `This folder is linked to ${link.artifact} on ${linked}, but BRICOLE_URL is ${host.origin}.`
      : `This folder's first publish, to ${linked}, did not finish, and BRICOLE_URL is now ${host.origin}. Publish to ${linked} again to finish it, or delete ${linkPath} to start over on ${host.origin}.`,
    { code: "host-mismatch", try: `export BRICOLE_URL=${pasted(origin)}`, exit: 1 },
  );
}

/** The artifact a command acts on. With none, the ID is unknown, so the sentence names --artifact. */
export async function target(given: ArtifactId | undefined, base: URL): Promise<ArtifactId> {
  if (given !== undefined) return given;
  const link = await readLink();
  if (link !== undefined) checkHost(link, base);
  if (link !== undefined && "artifact" in link) return link.artifact;
  throw usageError(
    link === undefined
      ? "No artifact to act on: this folder is not linked to one. Pass the artifact's ID with --artifact."
      : "No artifact to act on: this folder's first publish did not finish. Publish again, or pass the artifact's ID with --artifact.",
    null,
  );
}
