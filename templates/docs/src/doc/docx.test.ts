import { describe, expect, test } from "bun:test";
import { inflateSync } from "node:zlib";
import { toDocx } from "./docx";
import { asciiText, placeholderPng } from "./placeholder";
import { schema } from "./schema";
import { unzip } from "./zip";

/** A 2-bit indexed PNG's size and palette indices, read back with zlib. */
function decode(png: Uint8Array) {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  expect([png[24], png[25]]).toEqual([2, 3]);
  let at = 8;
  const idat: Uint8Array[] = [];
  while (at < png.length) {
    const length = view.getUint32(at);
    const type = new TextDecoder().decode(png.subarray(at + 4, at + 8));
    if (type === "IDAT") idat.push(png.subarray(at + 8, at + 8 + length));
    at += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = 1 + Math.ceil(width / 4);
  expect(raw.length).toBe(stride * height);
  const index = (x: number, y: number) =>
    (raw[y * stride + 1 + (x >> 2)]! >> (6 - 2 * (x & 3))) & 3;
  return { width, height, index };
}

describe("Word export pictures", () => {
  test("a chart's fallback PNG names the chart in place of a blank pixel", () => {
    const chart = schema.node("chart", {
      definition: { type: "bar", title: "Signups by week", x: "week", y: ["count"] },
    });
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360" viewBox="0 0 640 360"/>';
    const file = toDocx({
      title: "Growth",
      lang: "en",
      tabs: [{ title: "Main", parent: null, doc: schema.node("doc", null, [chart]) }],
      picture: () => ({
        bytes: new TextEncoder().encode(svg),
        type: "svg",
        width: 640,
        height: 360,
      }),
    });
    const parts = unzip(file);
    const fallback = parts.get("word/media/picture1-fallback.png");
    expect(fallback).toBeDefined();
    const { width, height, index } = decode(fallback!);
    expect([width, height]).toEqual([360, 203]);
    const counts = [0, 0, 0, 0];
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) counts[index(x, y)]!++;
    // The frame, and ink in both the title's colour and the hint's.
    expect(index(0, 0)).toBe(1);
    expect(counts[2]).toBeGreaterThan(200);
    expect(counts[3]).toBeGreaterThan(200);
    const document = new TextDecoder().decode(parts.get("word/document.xml"));
    expect(document).toContain('descr="Chart: Signups by week"');
  });

  test("the placeholder font draws the letters it is given", () => {
    const { index } = decode(placeholderPng(["T"], 30, 41));
    // A centred T: a bar of five, then a stem under its middle.
    const left = Math.round((30 - 5) / 2);
    const top = Math.round((41 - 14 + 7) / 2);
    const row = (y: number) =>
      Array.from({ length: 5 }, (_, x) => (index(left + x, top + y) === 2 ? "#" : ".")).join("");
    expect([0, 1, 6].map(row)).toEqual(["#####", "..#..", "..#.."]);
  });

  test("text outside ASCII is folded to what the font holds, and a long line is cut", () => {
    expect(asciiText("Ventes — été “2026” 📈")).toBe('Ventes - ete "2026" ?');
    const { index, width } = decode(placeholderPng(["x".repeat(200)], 60, 40));
    expect(width).toBe(60);
    expect(index(59, 20)).toBe(1);
  });
});
