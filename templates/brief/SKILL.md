---
name: bricole-brief
description: Publish a one-page Markdown brief on a Bricole host, where the people it is shared with can read it and comment on any passage. Use when an agent needs to share a written page (a plan, a week's schedule, a status note) and revise it from readers' comments. Edit brief.md, build one self-contained index.html, publish it with bricole.
---

# The Markdown brief

A brief is a static Bricole artifact: one `index.html` built from `brief.md`, with its style and script inlined. It has no server code, no database and no event stream. The host stores and serves the file and knows nothing about Markdown; everything that makes it a brief is in this folder.

| File                                    | What it is                                                                                  |
| --------------------------------------- | ------------------------------------------------------------------------------------------- |
| `brief.md`                              | The page. CommonMark; raw HTML is dropped. Its first `#` heading is the title.              |
| `style.css`                             | The page's typography and layout. Change the `--brief-*` tokens to restyle it.              |
| `src/main.ts`                           | The page script: connects to the host, widens selections to whole words, turns comments on. |
| `src/access.ts`                         | The footer: revision, who is signed in and who has access, from the SDK.                    |
| `src/snap.ts`                           | The word-widening, which is this template's own reading policy, not the SDK's.              |
| `scripts/build.ts`, `scripts/render.ts` | The build: Markdown to `dist/index.html`.                                                   |
| `bricole.json`                          | What `bricole` reads to build the manifest: the entry file, `index.html`.                   |
| `template.json`                         | This template's name, version, seed and vocabulary. The host never reads it.                |

## Build

Run these commands in the folder that contains `brief.md`. In a Bricole checkout, that’s `templates/brief`.

```sh
bun install
bun run build
```

The build writes `dist/index.html`, one self-contained page, and prints its size, its `sha256:` digest and its title. It copies `preview.png`, the cover, beside it. It is deterministic: an unchanged `brief.md`, `style.css` and `preview.png` rebuild to the same digests.

## Cover

`preview.png` is the cover: the picture people see for this brief on their grid of artifacts. `bricole.json` names it as `"preview"`, and the build copies it into `dist/`. The one here is a default, drawn from the fictional `brief.md` by `bun run cover`, which builds, then renders `dist/index.html` with a Chrome on this machine (set `CHROME` to its binary if it is elsewhere). Once your brief has its own text, replace the cover with a capture of it, with fictional data or the user's own, never private data from anywhere else: run `bun run cover` again, or save a screenshot of the published page. Keep it 16:10 (the default is 1200×750), PNG, JPEG or WebP, and under 1 MiB, then build and publish again. A JPEG or WebP keeps its own extension: change the `"preview"` key to match.

## Publish

You need a Bricole host URL and a credential that may create artifacts. A person signs in once with `bunx bricole login`, which keeps running until they allow it in a browser, so start it in the background and pass its address on; from a browser on another computer, it says where to hand back the address that browser ends on. A run with no person to sign in, such as CI, uses a `pat_` agent token in `BRICOLE_TOKEN` instead; keep it in the environment, never in a URL, a file you commit, a log or a message.

```sh
export BRICOLE_URL=https://bricole.example   # your host
bunx bricole login                            # or export BRICOLE_TOKEN for a run with no person
bunx bricole publish --title "Week of November 23"
```

`publish` publishes `dist/` as `bricole.json` describes it, and prints the artifact's `art_` ID, its revision and its address `/a/{id}`. Add `--json` for one JSON object with every request it made. On a local `wrangler dev --local-protocol https`, also set `NODE_TLS_REJECT_UNAUTHORIZED=0` for that one command, because the local certificate is self-signed; never set it against a real host.

- **The first publish creates the artifact in one request,** with `index.html` and `preview.png` inline, at revision 1, and links this folder to it in `.bricole/artifact.json`. Commit that file: the `art_` ID in it is the artifact's identity for its whole life.
- **Later publishes add the next revision:** `bunx bricole publish`, from the same folder. Without `--title` the title carries over. The CLI reads the head, publishes with `If-Match`, uploads the files it lacks when the host answers `422 missing-content`, and publishes again: three requests and one upload for each changed file.
- **One request instead,** when that matters: `PUT /api/artifacts/{id}` with `If-Match: "r<n>"` and `{"manifest": …, "content": {"sha256:<index>": {"utf8": "<index.html>"}, "sha256:<cover>": {"base64": "<preview.png>"}}}`.
- **`409 stale-revision`** means someone published since you read the head. Read it again, check what changed, and publish again.
- **Rolling back:** `bunx bricole rollback <n>` publishes revision n's manifest again and uploads nothing. Republishing a build identical to an earlier revision is recognised as a rollback too.

`bunx bricole publish --help` is the authority on its flags.

## Revise from comments

Readers comment from the shell's panel, on the whole page or on a passage. A passage comment names the block it is in (`data-bricole-anchor`, such as `b7`), the heading that block sits under (`data-bricole-label`) and the exact words selected.

With a CLI sign-in or an agent token, every tool named here runs as `bunx bricole call <tool>`, and `bunx bricole call <tool> --help` lists its arguments.

1. List the comments with the host's `listComments` operation or the `list_comments` MCP tool.
2. Find the passage by its quote first. Block keys are numbered in document order, so they shift when blocks are added above.
3. Edit `brief.md`, rebuild and publish.
4. Reply to or resolve the comment if your role allows it.

Without this checkout, read the head with `read_artifact`, then `index.html`'s bytes by digest with `read_blob`, and rewrite the Markdown from its `<main class="brief">`.

## Seed and test with fictional data

`brief.md` ships with a fictional school week. Replace it with the real page only on a real host, for the people it is meant for. Never put personal data in a test brief, a commit or a log.

## Rules the host holds you to

- **Links stay relative** or absolute `http`, `https` and `mailto` URLs. A relative link works on the artifact's own origin and in pinned history. Other schemes, such as `javascript:` and `data:`, are dropped by the build.
- **Cookies.** The brief sets none. A copy that needs one names it `__Host-app_…`, set with `Secure` and `Path=/` and no `Domain`; the host forwards and passes back no other.
- **No schema, so no migrations.** The brief declares no `database`, so expand-and-contract never applies to it. A copy that adds server code and a database becomes a different template and follows that template's rules.
- **No stream.** The brief declares no `live`, so it opens no event stream. Readers see a new revision through the shell; agents see it by reading the head.

## What the page does in a browser

- **Without a host**, as when `dist/index.html` is opened from disk, the page reads the same; it offers no comments, and its footer says it is not connected.
- **Behind a host**, the script calls the SDK's `connect()`, then turns on its annotator with `comments.annotate()`. Below the brief it shows the revision, "Signed in as", and Who has access from `people.list()`, owners first, with "(you)" beside the viewer.
- **For someone who opened a share link**, the brief reads the same, read only: the footer shows the revision and "Opened from a shared link", and names nobody, with no Who has access and no commenting.
- **When `connect()` fails**, the brief stays readable and the footer says why, in the SDK's own sentence. A failure to list people is said the same way under Who has access.
- **Word-widening.** A selection made by pointer or keyboard is widened to whole words before the annotator reads it, so a quote never starts mid-word. With the keyboard, Shift+Right grows the selection word by word and Shift+Left shrinks it word by word.

## What this template requires of the platform

Nothing beyond the public surface: `@bricole/sdk/browser` and `bricole`. It declares no bindings and needs no outbound network, secrets, `files` binding or data restore.
