// The brief's page script, inlined into index.html by scripts/build.ts. The page is
// complete without it. It connects to the host, shows the revision, who is signed in and who has
// access below the brief, widens selections to whole words, and turns on the SDK's annotator, so a
// reader can comment on a passage from the shell's panel.
import { connect, BricoleError } from "@bricole/sdk/browser";
import { connected, footer, unavailable } from "./access";
import { snapToWordsOn } from "./snap";

const meta = footer();
try {
  const { viewer, artifact, people, comments } = await connect();
  document.title = artifact.title;
  // Before annotate(), so the annotator reads the selection after it has been widened.
  snapToWordsOn(document);
  comments.annotate();
  await connected(meta, viewer, artifact, () => people.list());
} catch (error) {
  // The brief stays readable; the reader learns why there is no revision, access or commenting.
  unavailable(meta, error);
  if (!(error instanceof BricoleError)) throw error;
}
