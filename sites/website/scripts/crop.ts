// `bun run shots crop`: cuts the page's crops (src/shots.ts) out of the captures in ./captures and
// writes each as WebP at its widths into public/assets/shots/, replacing what was there. The same
// headless Chrome the captures use does the resampling and encoding, so this adds no dependency:
// each capture goes in as a data: URL (a file:// image would taint the canvas), createImageBitmap
// cuts and resizes the region, and an OffscreenCanvas encodes it.
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crops, file, widths, type ShotName } from "../src/shots";
import { Browser } from "./chrome";

const site = join(import.meta.dir, "..");
const captures = join(import.meta.dir, "captures");
const target = join(site, "public/assets/shots");
// Lossy at this quality keeps small UI text clean; the files stay a fraction of the PNGs.
const quality = 0.86;

export async function crop(): Promise<void> {
  const profile = await mkdtemp(join(tmpdir(), "bricole-crop-"));
  const browser = await Browser.launch(profile);
  let total = 0;
  try {
    const page = await browser.page(800, 600);
    const written = new Set<string>();
    for (const [name, shot] of Object.entries(crops) as [ShotName, (typeof crops)[ShotName]][]) {
      const png = await Bun.file(join(captures, shot.source)).bytes();
      const { x, y, width, height } = shot.region;
      for (const w of widths(shot)) {
        const h = Math.round((height * w) / width);
        const data = await page.evaluate<string>(`(async () => {
          const image = new Image();
          image.src = "data:image/png;base64,${Buffer.from(png).toString("base64")}";
          await image.decode();
          const bitmap = await createImageBitmap(image, ${x * 2}, ${y * 2}, ${width * 2}, ${height * 2},
            { resizeWidth: ${w}, resizeHeight: ${h}, resizeQuality: "high" });
          const canvas = new OffscreenCanvas(${w}, ${h});
          canvas.getContext("2d").drawImage(bitmap, 0, 0);
          const blob = await canvas.convertToBlob({ type: "image/webp", quality: ${quality} });
          const bytes = new Uint8Array(await blob.arrayBuffer());
          let binary = "";
          for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
          return btoa(binary);
        })()`);
        const out = file(name, w);
        const bytes = Buffer.from(data, "base64");
        await Bun.write(join(target, out), bytes);
        written.add(out);
        total += bytes.byteLength;
        console.log(`crop: ${out}  ${w}×${h}  ${bytes.byteLength} bytes`);
      }
    }
    for (const stale of await readdir(target))
      if (!written.has(stale)) await rm(join(target, stale));
  } finally {
    await browser.close();
    await rm(profile, { recursive: true, force: true });
  }
  console.log(`crop: ${(total / 1024).toFixed(0)} KiB in public/assets/shots/.`);
}
