import { expect, test } from "bun:test";
import { ArtifactId, Digest } from "@bricole/protocol";
import { host } from "./client";
import { fixedCredential } from "./sign-in";

const mebibyte = 1024 * 1024;
const artifact = ArtifactId.parse(`art_${"a".repeat(26)}`);
const digest = Digest.parse(`sha256:${"0".repeat(64)}`);
const size = 5 * mebibyte;

/** A host taking 2 MiB a request that answers each part with `next`. */
const listen = (sent: string[], next: (offset: number, length: number) => number) =>
  Bun.serve({
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/api")
        return Response.json({
          limits: { publish: { fileBytes: 2 * mebibyte, largeFileBytes: 8 * mebibyte } },
        });
      const { byteLength } = await request.arrayBuffer();
      const offset = Number(url.searchParams.get("offset"));
      sent.push(`${url.pathname.split("/").at(-1)} ${offset / mebibyte}+${byteLength / mebibyte}`);
      const received = next(offset, byteLength);
      return Response.json({ digest, size, received }, { status: received === size ? 201 : 200 });
    },
  });

test("a file over fileBytes goes up in parts, from what the host already holds", async () => {
  const sent: string[] = [];
  // An earlier run left the first 2 MiB here.
  using server = listen(sent, (offset, length) => (offset === 0 ? 2 * mebibyte : offset + length));
  const at = host(server.url, fixedCredential("pat_fictional"));
  expect(await at.upload(artifact, digest, new Uint8Array(size))).toBe(true);
  expect(sent).toEqual(["parts 0+2", "parts 2+2", "parts 4+1"]);
});

test("a host that takes nothing more ends the upload instead of repeating it", async () => {
  const sent: string[] = [];
  using server = listen(sent, (offset) => offset);
  const at = host(server.url, fixedCredential("pat_fictional"));
  await expect(at.upload(artifact, digest, new Uint8Array(size))).rejects.toThrow("stopped taking");
  expect(sent).toEqual(["parts 0+2"]);
});

test("the host's limits are asked once a run", async () => {
  let asked = 0;
  using server = Bun.serve({
    port: 0,
    async fetch(request) {
      if (new URL(request.url).pathname === "/api") {
        asked++;
        return Response.json({
          limits: { publish: { fileBytes: 2 * mebibyte, largeFileBytes: 8 * mebibyte } },
        });
      }
      const { byteLength } = await request.arrayBuffer();
      return Response.json({ digest, size: byteLength }, { status: 201 });
    },
  });
  const at = host(server.url, fixedCredential("pat_fictional"));
  await at.limits();
  await at.upload(artifact, digest, new Uint8Array(2 * mebibyte));
  await at.upload(artifact, digest, new Uint8Array(2 * mebibyte));
  expect(asked).toBe(1);
});
