---
name: animejs
description: Use Anime.js v4 for Bricole's Astro landing-page motion. Use when designing or revising illustrated product sequences, SVG drawing, path-following props, playback controls, or reduced-motion stage changes.
---

# Anime.js for the Bricole landing page

Start with the landing page's [motion rules](../../../sites/website/DESIGN.md#motion) and the [motion study](../../../sites/website/branding/motion/handoff.mp4). Name the change the viewer should understand and the element that must stay in place. Sketch the settled frames first. For the release board, the artifact address stays put as the comment attaches and the revision advances.

## Compose one interruptible sequence

Render the useful content in Astro HTML. Put browser playback in a processed Astro script and import only the modules the scene uses. Local bundled imports work in both the marketing Worker and the Bricole review artifact. CSS handles a single hover or focus transition.

Use one paused timeline for a scene with multiple parts. Give each beat a numeric position in milliseconds. Adding a child at the same position synchronizes it with another. In Anime.js 4.5, `<<` starts a child at the previous child's start and `<` at its end.

For a prop that draws a mark, use the same path, easing and duration for both the stroke and the tip. Put the path and prop in a common SVG viewBox; offset the image inside its moving group so the tip sits at the group's origin. This keeps the tip and stroke together as the artwork resizes. If the prop's angle stays fixed, use only the motion path's translation values.

```js
import { createTimeline } from "animejs/timeline";
import { createDrawable, createMotionPath } from "animejs/svg";

const timeline = createTimeline({ autoplay: false });
const pathMotion = createMotionPath(stroke);
const duration = 850;

timeline.add(createDrawable(stroke), { draw: ["0 0", "0 1"], duration, ease: "linear" }, 0).add(
  crayonGroup,
  {
    translateX: pathMotion.translateX,
    translateY: pathMotion.translateY,
    duration,
    ease: "linear",
  },
  0,
);
```

## Playback and accessibility

- Let the reader play, pause, revisit a stage and replay. Keep a single timeline owner and derive the board state from the current stage. Update text and revision numbers when their values change.
- On a stage selection, pause then seek to that stage's numeric time. For a nonvisual state update, render the stage directly. Keep these paths idempotent so repeated clicks and backward jumps preserve the right comment, owner and revision.
- Observe `prefers-reduced-motion` at initialization and on change. If it becomes active during playback, stop and settle the current stage. Give reduced-motion readers the same information and stage controls.
- Defer motion-only controls until enhancement succeeds. Keep the scene readable with JavaScript disabled, avoid announcing every animation frame, and preserve keyboard focus as the stage changes.
- On removal, revert the timeline and remove listeners/observers. Scope selectors to the scene. Measure the emitted Astro client chunk after changing imports. Build the public and review targets; check relative asset URLs in the review bundle.

## Sources

Project adaptation of [Charles Dove's Anime.js skill at a9b63ff](https://github.com/charlesdove977/animejs-claude-skill/tree/a9b63ffd2873832e2cb41a1f3bdd12f6ad63966a/skill), distributed under the [MIT license](LICENSE). The examples above use the [Anime.js 4.5 timeline](https://github.com/juliangarnier/anime/tree/v4.5.0/src/timeline) and [SVG helpers](https://github.com/juliangarnier/anime/tree/v4.5.0/src/svg). Check the [upstream documentation](https://animejs.com/documentation/) when changing API versions.
