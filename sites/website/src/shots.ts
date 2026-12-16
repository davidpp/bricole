// The page's crops of the product captures. `bun run shots` captures the real product into
// scripts/captures/ (1440×900 CSS pixels at 2x, kept out of public/ so they are never served), and
// `bun run shots crop` cuts each region below out of its capture and writes it as WebP at every
// width in `widths`, into public/assets/shots/. Regions are in the capture's CSS pixels. A region
// is the whole edit: nothing is painted over, so what a crop leaves out (the local host's address,
// `tok_` IDs) is not in the shipped file at all.

export type Region = { x: number; y: number; width: number; height: number };
export type Crop = { source: string; region: Region };

export const crops = {
  // Operators · Your data: the host's library, its four artifacts under Yours and Shared with you.
  library: { source: "home-list.png", region: { x: 100, y: 0, width: 430, height: 660 } },
  // Operators · Safe to run: the brief's own list of people, from "Who has access" down. The
  // artifact link above it shows the local host's address, so the region starts under it.
  access: { source: "brief-access.png", region: { x: 914, y: 230, width: 358, height: 342 } },
  // Mechanism · handoff: the comment panel after an agent published r4 while the reader had r3 open.
  revised: { source: "brief-revised.png", region: { x: 1043, y: 0, width: 397, height: 700 } },
  // Templates · Or start from ours: each template as it draws.
  "template-brief": { source: "brief-thread.png", region: { x: 340, y: 90, width: 702, height: 527 } },
  "template-starter": { source: "crm-thread.png", region: { x: 440, y: 176, width: 560, height: 420 } },
  "template-mockup": { source: "mockup-thread.png", region: { x: 388, y: 130, width: 652, height: 489 } },
  // Examples: the three example artifacts.
  "example-board": { source: "board-thread.png", region: { x: 212, y: 76, width: 828, height: 614 } },
  "example-brief": { source: "brief-thread.png", region: { x: 700, y: 0, width: 740, height: 640 } },
  // Connect an agent, from under the server URL and the command (both carry the local address).
  "example-crm": { source: "crm-connect.png", region: { x: 935, y: 452, width: 460, height: 283 } },
  // Phone crops of the two wide examples: the same screens, cut to what stays legible at 390px.
  "example-board-narrow": { source: "board-thread.png", region: { x: 212, y: 76, width: 470, height: 430 } },
  "example-brief-narrow": { source: "brief-thread.png", region: { x: 1043, y: 0, width: 397, height: 470 } },
} satisfies Record<string, Crop>;

export type ShotName = keyof typeof crops;

/** The widths each crop is written at: up to the capture's own 2x pixels, never past them. */
export function widths({ region }: Crop): number[] {
  const full = region.width * 2;
  return [...new Set([480, 800, full].filter((width) => width <= full))].sort((a, b) => a - b);
}

export const file = (name: ShotName, width: number) => `${name}-${width}.webp`;
