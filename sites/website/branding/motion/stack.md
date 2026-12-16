# Motion runtime for the Bricole landing page

Selected November 26, 2026. The landing workspace uses **Anime.js 4.5.0**. A plain Astro client script can import its ES modules. For the release-board handoff, a single timeline can synchronize the crayon, the mark and the comment, and seek directly to a stage when a visitor picks one. The drawing and motion-path helpers accept the same SVG geometry. [Astro client scripts](https://docs.astro.build/en/guides/client-side-scripts/) · [Anime.js timeline](https://animejs.com/documentation/timeline/) · [SVG motion paths](https://animejs.com/documentation/svg/createmotionpath/) · [SVG drawing](https://animejs.com/documentation/svg/createdrawable/)

## What the candidate imports cost

Each measurement used a separate exported browser entry bundled by Bun 1.4.4 with minification, ES modules and gzip level 9. The probes isolate runtime choices. The shipped page also includes its storyboard logic, styles and artwork.

| Package and import | Probe | Minified JS | Gzip bytes |
| --- | --- | ---: | ---: |
| [Motion 14.14.0 mini](https://motion.dev/docs/animate), `animate` from `motion/mini` | Fade and translate a note with one player | 9,324 | 3,586 |
| [Motion 14.14.0 hybrid](https://motion.dev/docs/animate), `animate` from `motion` | Sequence an SVG stroke and note entrance | 76,956 | 27,917 |
| Anime.js 4.5.0, `createTimeline` from `animejs/timeline`, `createMotionPath` and `createDrawable` from `animejs/svg` | Synchronize the pen with the stroke and bring in the note | 36,847 | 14,518 |
| [GSAP 3.15.1 and MotionPathPlugin](https://gsap.com/docs/v3/Plugins/MotionPathPlugin/) | Move the pen along the path and bring in the note on a timeline | 93,303 | 36,853 |

Motion mini fits independent gestures. Using it here would put multi-stage coordination and seeking in the page’s code. Anime.js provides that sequencing with a smaller measured payload than the other timeline entries. GSAP’s path alignment remains relevant for future work involving objects in different transformed coordinate systems.

Keep the board, address and stage descriptions in the initial HTML. Apply the library where a drawn connection shows what changed. A reader using reduced motion can select the completed stage directly. [Timeline seeking](https://animejs.com/documentation/timeline/timeline-methods/seek/)
