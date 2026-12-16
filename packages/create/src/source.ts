// Where the templates come from: the ones shipped inside this package, the
// checkout's templates/ at its committed HEAD when run from a checkout, or `--from` a repository.
import { join, resolve } from "node:path";
import manifest from "../package.json" with { type: "json" };
import { Failure, shown, type Source } from "./args";
import { parseIndex, type Entry } from "./catalog";
import { assertNoLinks, type CopiedFrom } from "./copy";
import { withCheckout } from "./git";

export const version: string = manifest.version;

/** A catalog ready to copy from: its entries, the folder that holds `templates/`, its provenance. */
export type Catalog = {
  readonly entries: readonly Entry[];
  readonly root: string;
  /** Makes `templates/<path>` present under `root`; a sparse git checkout fetches it then. */
  readonly add: (path: string) => Promise<void>;
  readonly copiedFrom: CopiedFrom;
};

/** The catalog under `root`; `where` names it for the reader when there is none. */
async function readIndex(root: string, where: string): Promise<Entry[]> {
  const index = Bun.file(join(root, "templates", "index.json"));
  if (!(await index.exists())) throw new Failure(`${where} has no templates/index.json.`);
  // A linked templates/ or index.json could be read from, or lead a copy, outside the catalog.
  await assertNoLinks(join(root, "templates"));
  return parseIndex(await index.json());
}

/**
 * The built package carries `templates/` beside its script (pack.ts). Run from source, this file
 * sits in packages/create/src of a checkout, whose templates/ is read at HEAD, never the working
 * tree, so a copy is always of committed content.
 */
const shipped = import.meta.dir;
const checkout = resolve(import.meta.dir, "../../..");

export async function withCatalog<T>(
  from: Source | undefined,
  use: (catalog: Catalog) => Promise<T>,
): Promise<T> {
  if (from === undefined && (await Bun.file(join(shipped, "templates", "index.json")).exists()))
    return use({
      entries: await readIndex(shipped, manifest.name),
      root: shipped,
      add: async () => {},
      copiedFrom: { package: manifest.name, version },
    });
  const source = from ?? { repository: checkout, ref: "HEAD" };
  return withCheckout(source, async ({ dir, commit, add }) =>
    use({
      entries: await readIndex(
        dir,
        `${shown(source.repository, "<dir>")} at ${shown(source.ref, "--ref")}`,
      ),
      root: dir,
      add: (path) => add(`templates/${path}`),
      copiedFrom:
        from === undefined
          ? { package: manifest.name, version, commit }
          : { repository: from.repository, ref: from.ref, commit },
    }),
  );
}
