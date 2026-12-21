# Release the Bricole manual

The manual is a static website artifact. Its private head can advance while its public address continues to serve the last released revision. The landing page has its own artifact and release history.

On pew.bricole.app the manual is artifact `art_uqwv2gpohs66kcqck47x7px7io`, and readers find it at https://docs.bricole.app/docs/. That address is the `docs.bricole.app` entry under `websites` in the operator file for pew.bricole.app, which serves whatever revision `set_public_website` released. The direct origin `https://site-uqwv2gpohs66kcqck47x7px7io.bricole.app` serves the same revision; link readers to the short address only.

## Build and inspect

From a clean, gated checkout of main, run:

```sh
bun run docs:build
```

Publish `sites/docs/dist` with `sites/docs/bricole.json`. The entry at the root takes readers to `/docs/`. Fresh requests for a guide use its trailing slash, for example `/docs/installation/`. The build also contains Markdown for readers using agents and the static search index at `/api/search.json`. Review those outputs along with the HTML since a release exposes every file in the bundle.

## Publish the candidate

Set `BRICOLE_URL` to the selected Bricole installation. For an authenticated MCP session, use `create_artifact` with the title **Bricole documentation** the first time. Keep its artifact ID in the release record and reuse it for every revision. Set the shell variable `ARTIFACT` to that ID.

Call `mint_publish_credential` for this artifact. Pass its full JSON answer directly to the following command on standard input, keeping the credential out of arguments, files, and logs.

```sh
bun packages/publish/src/cli.ts publish sites/docs/dist \
  --config sites/docs/bricole.json --artifact "$ARTIFACT" --credential-stdin --json
```

Alternatively, with a creator's service token in `BRICOLE_TOKEN`, use `--new --title 'Bricole documentation'` for the first publish and `--artifact "$ARTIFACT"` for updates. Omit `--credential-stdin` on that path. Record the returned artifact and revision.

## Release and verify

As the artifact's owner, call `set_public_website` using the artifact ID and the exact revision from the publish receipt. The tool returns the public `url` and `liveRevision`. A stale-revision refusal means the head changed. Inspect the new head before choosing a revision to release.

Set `DOCS_URL` to `https://docs.bricole.app`, which `customUrls` in the answer lists, or to the returned `url` on another installation. These requests exercise the website without a session:

```sh
curl -fsS "$DOCS_URL/docs/installation/" | rg -o 'Install a Bricole host' | head -1
curl -fsS "$DOCS_URL/api/search.json" | jq -e 'type == "object"'
curl -sS -o /dev/null -w '%{http_code}\n' "$DOCS_URL/docs/missing-page/"
```

Expect the guide title, a JSON object, and a 404. Check the root link, another guide's direct URL, a linked stylesheet and a font. In a browser, open the public address, use the sidebar and search to reach a guide, then reload it. Record the source commit, public URL, live revision and checks.

To restore an earlier website, roll the artifact back to the desired revision, then explicitly release the resulting new head with `set_public_website`. To take the website offline, use the same operation with `revision: null`.
