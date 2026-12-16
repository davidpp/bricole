---
version: 1
slug: "src-edge-shell-home-ts"
primary_target: "src/edge/shell/home.ts"
related_targets:
  [
    "apps/host/src/edge/shell/layout.ts",
    "apps/host/src/edge/shell/ui/tokens.css",
    "packages/shell/src/admin/listing.ts",
  ]
---

# Host library and shared chrome (home, page frame, top bar)

Mode: Operate. A person opens their host to find an artifact a teammate or an agent published, then opens it. The library is the reference screen every other host page follows. The world is the Bricole brand from `sites/website/DESIGN.md`; the old "Manifestation glass" world is retired and is anti-reference.

Audience: people on a team who were sent an artifact link, and creators whose agents publish. Task: scan what I can open, filter by name, open one, switch Cards or List, sort by last updated (default) or created. Content: title, owners, my role, revision, the date the list is ordered by (last publish, or the date I joined), and the artifact's own preview image when the host has one. Kind, last publisher and who can open it are not in the listing yet (protocol seam), so the grid leaves room for them. Constraints: server-rendered, complete without JavaScript, every route and its tests keep their meaning, light and dark follow the system (owner commitment, Nov 24).

## Direction contract

THESIS: The host is the product the landing page shows: a white, precise SaaS list of artifacts, typeset in one engineered family, where the brand lives in the wordmark's red dot, the mono revisions and a single green for focus and links. Refuses the floating glass bar over a brand-tinted canvas, the sheet-on-canvas page, and illustrated cardboard covers.
OWN-WORLD: Paper #fff ground, wash #f6f7f8 for hover and frame bars, hairline rules #e4e5e8, ink #15171A, ink 2 #50555C, Bench green #17613F for links, focus and checked state only, the primary button in ink. Funnel Display for page titles only, Funnel Sans for UI, Fragment Mono for ids, revisions and addresses. 8px controls, 12px list cards, 14px frames, round chips and avatars. Soft ink lift only on frames; glass only on the sticky top bar. Dark: graphite paper with the same roles.
STORY: The person sees whose host this is, reads their artifacts as a table (what it is, whose, what they may do, which revision), narrows it by typing, and opens one in a click; with nothing yet, the page says what will appear and how.
FIRST VIEWPORT: A 56px sticky bar, frosted paper with a bottom hairline: wordmark left, then Artifacts and Search links, the person's ink avatar disc and name right. Below, a 1200px container: "Artifacts" in Funnel Display 650 at 1.75rem, a Last updated | Created segmented sort then a Cards/List segmented switch right-aligned on the same line, then a 40px filter field with a search glyph. Then "Yours" as a bordered 12px list card with a caption header row (Artifact, Revision, Added) and 56px rows, then "Shared with you" with Owner and Access columns. Cards view: five compact cards to a 1200px row, each led by the artifact's preview in a 16:10 wash frame with a bottom rule when it has one, then the title at row size, then one muted meta line (date and mono revision, or the owner, role and date when shared) ending in a single tag chip and `+n`, which move to their own line only when they cannot fit; no address bar, and the owner's `…` floats on a glass disc over the preview's corner, on hover, focus, or always on touch. The preview is the artifact's own rendering, not a cover: the retired illustrated covers stay refused. A card without one is the title and meta alone; in a mixed row, cards stretch and their meta lines share the bottom edge. The list view shows no image. Phone: rows become two lines, the bar keeps wordmark, nav and the avatar.
FORM: Pinned by the request, so no roll. seed: none (pinned): "The world derives from `sites/website/DESIGN.md`: Funnel Display for page titles only, Funnel Sans for UI, Fragment Mono for ids, revisions and URLs, the red-dot wordmark, white ground, ink `#15171A` and Bench green `#17613F`" and "the host's library should look like that product" (`sites/website/src/components/HostList.astro`).
FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance

## References

Craft bar for a clean SaaS library (read-only Mobbin, inspiration for structure, never the look):

- Replit projects table with search, filters and a grid/list toggle: https://mobbin.com/screens/3892ede1-aaca-42b4-8593-323273e16948
- Contra projects table in a bordered card with a toolbar: https://mobbin.com/screens/01c49a12-ca35-4d2e-8f53-e88fd421fd23
- Descript "Shared with me" with owner avatars and a view switch: https://mobbin.com/screens/6549c54d-76f9-4287-89af-7f21ebbdf1bd
- Base44 files table with a page title and lede: https://mobbin.com/screens/e1ffa073-f28e-4f17-b51d-f6c12c18285c

## Unresolved

- Kind, last publisher and access count need `ListedArtifact` fields (a protocol change).
- Whether List becomes the default view (settings.ts and index.ts).
- `/assets/*` answers `private, no-store`, so the fonts refetch on each page (a host change in apps/host/src/edge/app.ts).
