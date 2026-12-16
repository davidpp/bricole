// The page's side of the document's files (src/files.ts): upload one with its progress, read a CSV's
// text for a chart, and what its uploader said it came from. Paths are relative, as in api.ts: the
// page is also served under a pinned revision's path.
import type { FileMeta } from "../files";

export type { FileMeta };

/** Where a file's bytes are read: a picture inline, anything else as a download. */
export const fileUrl = (file: string) => `api/files/${encodeURIComponent(file)}`;

/** The most bytes one upload takes, as the server holds it. */
export const maxUploadBytes = 10 * 1024 * 1024;

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
}

/**
 * Sends one file's bytes. XMLHttpRequest rather than fetch, because only it reports upload
 * progress. Resolves with the stored file, or rejects with a sentence a person can act on.
 */
export function upload(file: File, onProgress: (fraction: number) => void): Promise<FileMeta> {
  if (file.size > maxUploadBytes)
    return Promise.reject(
      new Error(`${file.name} is ${formatSize(file.size)}; a file is at most 10 MB.`),
    );
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    // The name rides in the URL: the host forwards only an allowlist of headers to app code.
    request.open("POST", `api/files?name=${encodeURIComponent(file.name.slice(0, 200))}`);
    request.setRequestHeader("Content-Type", file.type || "application/octet-stream");
    request.setRequestHeader("Accept", "application/json");
    request.upload.addEventListener("progress", (event) => {
      if (event.lengthComputable) onProgress(event.loaded / event.total);
    });
    request.addEventListener("load", () => {
      let body: unknown;
      try {
        body = JSON.parse(request.responseText);
      } catch {
        body = undefined;
      }
      if (request.status >= 200 && request.status < 300 && isMeta(body)) resolve(body);
      else {
        const message = (body as { message?: unknown } | undefined)?.message;
        reject(
          new Error(
            typeof message === "string"
              ? message
              : "The document did not take the file. Try again.",
          ),
        );
      }
    });
    request.addEventListener("error", () =>
      reject(
        new Error("The upload did not reach the document. Check the connection and try again."),
      ),
    );
    request.send(file);
  });
}

function isMeta(value: unknown): value is FileMeta {
  const meta = value as Partial<FileMeta> | null | undefined;
  return typeof meta?.file === "string" && typeof meta.name === "string";
}

// A file's bytes never change under its id, so its text and its record are read once per page.
const texts = new Map<string, Promise<string | undefined>>();
const metas = new Map<string, Promise<FileMeta | undefined>>();

/** A text file's contents, such as a chart's CSV; undefined when it cannot be read. */
export function fileText(file: string): Promise<string | undefined> {
  let found = texts.get(file);
  if (found === undefined) {
    found = fetch(fileUrl(file)).then(
      (response) => (response.ok ? response.text() : undefined),
      () => undefined,
    );
    texts.set(file, found);
  }
  return found;
}

/** A file's record, its uploader's account of where it came from included. */
export function fileMeta(file: string): Promise<FileMeta | undefined> {
  let found = metas.get(file);
  if (found === undefined) {
    found = fetch(`${fileUrl(file)}?meta`, { headers: { accept: "application/json" } }).then(
      async (response) => {
        const body: unknown = response.ok ? await response.json() : undefined;
        return isMeta(body) ? body : undefined;
      },
      () => undefined,
    );
    metas.set(file, found);
  }
  return found;
}
