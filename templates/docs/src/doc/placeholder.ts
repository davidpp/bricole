// A small PNG that names a picture Word cannot draw: the fallback its format asks for beside an SVG,
// which Word 2016 and earlier show in its place. A Worker has no canvas to rasterize the SVG, so
// this draws a few lines of text in a 5×7 pixel font on a framed panel, written as an indexed PNG
// in stored (uncompressed) deflate blocks.
import { crc32 } from "./zip";

/** Each printable ASCII character from space to tilde: 7 rows of 5 bits, as hex. */
const glyphs = [
  "00000000000000",
  "04040404040004",
  "0a0a0a00000000",
  "0a0a1f0a1f0a0a",
  "040f140e051e04",
  "18190204081303",
  "0c12140815120d",
  "0c040800000000",
  "02040808080402",
  "08040202020408",
  "0004150e150400",
  "0004041f040400",
  "000000000c0408",
  "0000001f000000",
  "00000000000c0c",
  "00010204081000",
  "0e11131519110e",
  "040c040404040e",
  "0e11010204081f",
  "1f02040201110e",
  "02060a121f0202",
  "1f101e0101110e",
  "0608101e11110e",
  "1f010204080808",
  "0e11110e11110e",
  "0e11110f01020c",
  "000c0c000c0c00",
  "000c0c000c0408",
  "02040810080402",
  "00001f001f0000",
  "08040201020408",
  "0e110102040004",
  "0e11010d15150e",
  "0e1111111f1111",
  "1e11111e11111e",
  "0e11101010110e",
  "1c12111111121c",
  "1f10101e10101f",
  "1f10101e101010",
  "0e11101711110f",
  "1111111f111111",
  "0e04040404040e",
  "0702020202120c",
  "11121418141211",
  "1010101010101f",
  "111b1515111111",
  "11111915131111",
  "0e11111111110e",
  "1e11111e101010",
  "0e11111115120d",
  "1e11111e141211",
  "0f10100e01011e",
  "1f040404040404",
  "1111111111110e",
  "11111111110a04",
  "1111111515150a",
  "11110a040a1111",
  "1111110a040404",
  "1f01020408101f",
  "0e08080808080e",
  "00100804020100",
  "0e02020202020e",
  "040a1100000000",
  "0000000000001f",
  "08040200000000",
  "00000e010f110f",
  "1010161911111e",
  "00000e1010110e",
  "01010d1311110f",
  "00000e111f100e",
  "0609081c080808",
  "000f11110f010e",
  "10101619111111",
  "04000c0404040e",
  "0200060202120c",
  "10101214181412",
  "0c04040404040e",
  "00001a15151111",
  "00001619111111",
  "00000e1111110e",
  "00001e111e1010",
  "00000d130f0101",
  "00001619101010",
  "00000e100e011e",
  "08081c08080906",
  "0000111111130d",
  "00001111110a04",
  "0000111115150a",
  "0000110a040a11",
  "000011110f010e",
  "00001f0204081f",
  "02040408040402",
  "04040404040404",
  "08040402040408",
  "00000815020000",
];

const glyph = (char: string): string => glyphs[(char.codePointAt(0) ?? 63) - 32] ?? glyphs[31]!;

const plain: Record<string, string> = {
  "‘": "'",
  "’": "'",
  "“": '"',
  "”": '"',
  "–": "-",
  "—": "-",
  "…": "...",
  " ": " ",
};

/** Text the font can draw: accents dropped, typographic punctuation made ASCII, the rest a `?`. */
export function asciiText(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[^\x20-\x7e]/gu, (char) => plain[char] ?? "?");
}

const advance = 6;
const lineHeight = 14;
const margin = 12;
// Panel, frame, primary text, secondary text.
const palette = [0xf5f5f3, 0xcfcfca, 0x2f2f2d, 0x75756f];

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

/** Raw bytes as a zlib stream of stored deflate blocks. */
function zlibStored(raw: Uint8Array): Uint8Array {
  const blocks = Math.max(1, Math.ceil(raw.length / 0xffff));
  const out = new Uint8Array(2 + raw.length + blocks * 5 + 4);
  out[0] = 0x78;
  out[1] = 0x01;
  let at = 2;
  for (let block = 0; block < blocks; block++) {
    const part = raw.subarray(block * 0xffff, (block + 1) * 0xffff);
    out[at] = block === blocks - 1 ? 1 : 0;
    out[at + 1] = part.length & 0xff;
    out[at + 2] = part.length >> 8;
    out[at + 3] = ~part.length & 0xff;
    out[at + 4] = (~part.length >> 8) & 0xff;
    out.set(part, at + 5);
    at += 5 + part.length;
  }
  let a = 1;
  let b = 0;
  for (const byte of raw) {
    a = (a + byte) % 65521;
    b = (b + a) % 65521;
  }
  new DataView(out.buffer).setUint32(at, ((b << 16) | a) >>> 0);
  return out;
}

/**
 * A framed panel `width` pixels wide, with `height` in proportion to the picture it stands for,
 * and the lines centred on it: the first dark, the rest grey. A line too long is cut with `...`.
 */
export function placeholderPng(
  lines: readonly string[],
  width: number,
  height: number,
): Uint8Array {
  const w = Math.max(2 * margin + advance, Math.round(width));
  const h = Math.max(2 * margin + lines.length * lineHeight, Math.round(height));
  const pixels = new Uint8Array(w * h);
  for (let x = 0; x < w; x++) pixels[x] = pixels[(h - 1) * w + x] = 1;
  for (let y = 0; y < h; y++) pixels[y * w] = pixels[y * w + w - 1] = 1;
  const fits = Math.floor((w - 2 * margin) / advance);
  const top = Math.round((h - lines.length * lineHeight + (lineHeight - 7)) / 2);
  lines.forEach((line, index) => {
    let text = asciiText(line);
    if (text.length > fits) text = `${text.slice(0, Math.max(0, fits - 3)).trimEnd()}...`;
    const left = Math.round((w - (text.length * advance - 1)) / 2);
    const y0 = top + index * lineHeight;
    [...text].forEach((char, i) => {
      const rows = glyph(char);
      for (let row = 0; row < 7; row++) {
        const bits = parseInt(rows.slice(row * 2, row * 2 + 2), 16);
        for (let col = 0; col < 5; col++)
          if (bits & (0x10 >> col))
            pixels[(y0 + row) * w + left + i * advance + col] = index === 0 ? 2 : 3;
      }
    });
  });

  // Two bits a pixel, each row led by its filter byte (none).
  const stride = 1 + Math.ceil(w / 4);
  const raw = new Uint8Array(stride * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      raw[y * stride + 1 + (x >> 2)]! |= pixels[y * w + x]! << (6 - 2 * (x & 3));
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, w);
  view.setUint32(4, h);
  header.set([2, 3, 0, 0, 0], 8);
  const colors = Uint8Array.from(
    palette.flatMap((rgb) => [rgb >> 16, (rgb >> 8) & 0xff, rgb & 0xff]),
  );
  const parts = [
    Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a),
    chunk("IHDR", header),
    chunk("PLTE", colors),
    chunk("IDAT", zlibStored(raw)),
    chunk("IEND", new Uint8Array(0)),
  ];
  const png = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    png.set(part, at);
    at += part.length;
  }
  return png;
}
