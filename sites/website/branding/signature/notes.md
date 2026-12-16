# Bricole signature options

November 27, 2026. Open [index.html](index.html) through a local static server (for example `python3 -m http.server` from this folder). Everything it loads sits in this folder. This is the exploration behind the identity choice; the chosen signature (Funnel Display, Funnel Sans and Fragment Mono, with the red-dot wordmark) is what [DESIGN.md](../../DESIGN.md) documents and `src/styles/global.css` loads.

The direction, from November 27, 2026: a white, precise, quiet startup page. Children's drawing and bricolage appear only as small highlights, and no single theme governs the page. The old forest-green chamfered "b" may come back in small doses. The cream ground stays out.

## Type pairings

Each display face sits outside Impeccable's list of default faces. All nine families are self-hosted WOFF2 under the SIL Open Font License 1.1. The licence for each family is in `fonts/<family>-OFL.txt`.

| Option | Display | Body and controls | Mono | Character |
| --- | --- | --- | --- | --- |
| A. Funnel | Funnel Display, set at 650 | Funnel Sans | Fragment Mono | Engineered grotesk with ink traps. Precise without being cold. Display and body come from one family, so the page reads as one voice. |
| B. Parkinsans | Parkinsans 600 | Hanken Grotesk | Martian Mono | Round geometric with a playful single-storey "a" and short descenders. The friendliest of the three, and the closest to a children's-book voice. |
| C. Young Serif | Young Serif | Onest | JetBrains Mono | A heavy, soft-cornered serif. It reads warm and editorial. It has a single weight, which limits the display ramp. |

Each pairing is shown with the hero line, a body paragraph, a heading and label step, and a code line.

## Wordmark and mark

All marks are outlined SVG, with type converted to paths, so they render without the fonts. They were outlined with fontkit from the OFL TTFs. Each is shown at a nav height of 28px and at 64, 32 and 16px, with a 16px browser-tab mock.

- **A. Block tower:** a "b" built from two toy blocks. The ink stem is upright. The green block with a round hole is set down about 7° off square, the hand-placed touch. The wordmark is Funnel Display 700. At 16px the hole closes up and the mark reads as two shapes, not a "b".
- **B. Red dot:** a Parkinsans 700 "b" with a wax-red dot where a hand put it. In the wordmark the "i" is dotless, and its dot is the same red, slightly large and off the stem. It holds at 16px. As a lockup, the mark and wordmark say "b" twice, so the nav should use the wordmark alone.
- **C. Chamfered b:** the old identity's chamfered stem, redrawn as geometry in Bench green, with a Young Serif wordmark. It is crisp at every size, but the geometric mark and the soft serif do not share a voice.
- **Recommended:** B's red dot on A's face (`wordmark-rec.svg`, `mark-rec.svg`). The nav uses the wordmark alone. The favicon is the Funnel "b" with the dot.

## Palette

WCAG 2 contrast ratios against white, computed from the hex values:

| Role | Hex | Contrast | Use |
| --- | --- | --- | --- |
| Paper | `#FFFFFF` | n/a | Ground |
| Wash | `#F6F7F8` | 1.07:1 | Hover, code blocks, bars |
| Rule | `#E4E5E8` | 1.26:1 | Borders |
| Ink | `#15171A` | 17.96:1 | Text, primary button |
| Ink 2 | `#50555C` | 7.51:1 (7.00:1 on wash) | Secondary text |
| Bench green | `#17613F` | 7.45:1, also white on green | The one accent: focus ring, links, the Live status. It is a small dose of the old green. |
| Wax red | `#BB3E36` | 5.45:1 | Crayon circle. The Blocked status text stays ink; the circle flags it. |
| Crayon blue | `#3157D6` | 6.06:1 | Margin notes |
| Yellow | `#F5BC0B` | 1.74:1 | Underlines and text selection only, never text |
| Crayon green | `#408A4D` | 4.23:1 | Arrows. Large marks only, never body text. |

The crayon hexes are the median colour of the generated PNGs, so the swatches match the marks. Body text is Ink, and the lowest body-text ratio is Ink 2 on wash at 7.00:1. Both clear the 4.5:1 floor.

## Crayon highlight kit

`crayon/` holds a circle (wax red), an underline (yellow), an arrow (green) and a margin note reading "who owns this?" (blue). Each is a PNG with real alpha, 960px wide and cropped to the mark. Codex generated them with its image tool on transparent backgrounds. Each file carries its exact generation prompt in a PNG tEXt chunk, readable with `impeccable embed-prompt <file> --read`, and in a `.prompt.txt` sidecar. Alpha ranges from 0 to 255 across every file, and they composite cleanly on white.

## Applied samples

Each pairing gets a nav, a hero with primary and secondary buttons, and a "November rollout" card at the fictional address rollout.acme.dev. The red crayon circle sits on the Blocked cell. Buttons come in 32, 40 and 44px heights. They have a 120ms colour transition, a hover tint and a two-ring focus (paper, then Bench green). Disabled is 45% opacity. A states strip under each sample renders rest, hover, focus and disabled statically, because a screenshot cannot show hover. Sample A uses the recommended wordmark.

## Recommendation

**Use A's type (Funnel Display, Funnel Sans and Fragment Mono) with the red-dot wordmark, the palette as shown, and crayon only as marks on top of real UI.**

Funnel is the only pairing whose display face reads precise first and friendly second. Its ink traps give the type a built, engineered character without decoration, which fits "white, precise, quiet". Display and body come from one family, so controls and headlines share proportions, and the buttons look like one system with the hero. Parkinsans (B) is charming but tips toward children's product. Young Serif (C) pulls the page editorial and comes in one weight.

The red dot is the smallest possible handmade gesture. It holds at 16px, and it is the same wax red as the crayon circle, so the logo and the highlights read as one hand. The block tower is the more literal bricolage idea, but it loses the "b" at favicon size. Keep the chamfered b as a historical nod at most.

## Not settled here

- Hover, focus and the live page need a look in a real browser; the screenshots are headless renders.
- Funnel Display's "b" has a spur at the foot of the stem. It is part of the face. At 16px it reads as a small notch in the favicon. If the notch matters, the favicon "b" can be drawn without the spur.
- No dark scheme was explored. The direction is a white page.
