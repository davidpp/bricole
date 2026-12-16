// The file tools: an agent uploads an image, an attachment or a chart's CSV as base64 or text, in
// one call or in parts, and cites the id it answers in edit_doc's content.
import { suggestOnlyMessage, suggestsOnly } from "../suggestions";
import { type FileMeta, maxFileBytes, storeFile } from "../files";
import { pictureTypes } from "../pictures";
import type { Database } from "../schema";
import type { Caller } from "../store";
import { refuse } from "./refusal";
import { attempt, type ToolOutcome } from "./store";

type Args = Record<string, unknown>;

/** What one call's arguments carry at most: the host refuses a call over 1 MiB of JSON. */
export const maxPartBytes = 700 * 1024;

function decodeBase64(text: string): Uint8Array {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(text.replace(/\s+/g, "")))
    return refuse("bad_request", "base64 is the bytes in standard base64.");
  const binary = atob(text.replace(/\s+/g, ""));
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

/** How a block cites the file, as an outline would print it. */
function citing(meta: FileMeta): Record<string, unknown> {
  if (!meta.complete) return { next: { file: meta.file, offset: meta.size } };
  if ((pictureTypes as readonly string[]).includes(meta.type))
    return {
      cite: `![${meta.name}](blob/${meta.file})`,
      block: { type: "image", file: meta.file },
    };
  if (meta.type === "text/csv" || meta.name.toLowerCase().endsWith(".csv"))
    return {
      cite: `{"kind": "file", "file": "${meta.file}"} as a chart source`,
      block: { type: "attachment", file: meta.file },
    };
  return {
    cite: `[${meta.name}](blob/${meta.file})`,
    block: { type: "attachment", file: meta.file },
  };
}

export function uploadFile(db: Database, caller: Caller, args: Args, now: Date): ToolOutcome {
  return attempt(() => upload(db, caller, args, now));
}

function upload(db: Database, caller: Caller, args: Args, now: Date): ToolOutcome {
  // A picture or file can't be suggested, so someone who may only suggest has no use for one.
  if (suggestsOnly(caller)) return refuse("forbidden", suggestOnlyMessage);
  const { base64, text, more, file, offset, name, type, origin } = args;
  if ((base64 === undefined) === (text === undefined))
    return refuse("bad_request", "Send the bytes as base64, or text for a CSV or other text file.");
  if (base64 !== undefined && typeof base64 !== "string")
    return refuse("bad_request", "base64 is a string.");
  if (text !== undefined && typeof text !== "string")
    return refuse("bad_request", "text is a string.");
  if (more !== undefined && typeof more !== "boolean")
    return refuse("bad_request", "more is true when another part follows.");
  if (file !== undefined && typeof file !== "string")
    return refuse("bad_request", "file is the id the first part answered.");
  if (file !== undefined && (typeof offset !== "number" || !Number.isSafeInteger(offset)))
    return refuse(
      "bad_request",
      "offset is where this part goes: the size the previous part answered.",
    );
  if (file === undefined && offset !== undefined && offset !== 0)
    return refuse("bad_request", "A file's first part is at offset 0; continue one with file.");
  if (file === undefined && typeof name !== "string")
    return refuse("bad_request", "name is the file's name, such as chart.csv or photo.png.");
  if (type !== undefined && typeof type !== "string")
    return refuse("bad_request", "type is a media type such as image/png or text/csv.");
  const bytes =
    typeof base64 === "string" ? decodeBase64(base64) : new TextEncoder().encode(text as string);
  if (bytes.length > maxPartBytes)
    return refuse(
      "too_large",
      `One call carries at most ${maxPartBytes} bytes: send the rest in parts with more: true, then file.`,
      { limit: maxPartBytes },
    );
  const stored = storeFile(
    db,
    caller,
    {
      bytes,
      ...(file === undefined ? {} : { file, offset: offset as number }),
      ...(typeof name === "string" ? { name } : {}),
      ...(typeof type === "string" ? { type } : text !== undefined ? { type: "text/csv" } : {}),
      ...(origin === undefined ? {} : { origin }),
      ...(more === true ? { more: true } : {}),
    },
    now,
  );
  if (!stored.ok)
    return refuse(
      stored.error === "forbidden"
        ? "forbidden"
        : stored.error === "too-large"
          ? "too_large"
          : "bad_request",
      stored.message,
      stored.error === "too-large" ? { limit: maxFileBytes } : undefined,
    );
  return { ok: true, value: { ...stored.value, ...citing(stored.value) } };
}
