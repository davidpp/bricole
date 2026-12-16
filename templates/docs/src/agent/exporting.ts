// The export tool: the document as Word (every tab) in base64, or one tab as Markdown, HTML or text.
import { base64, exportDoc, exportFormats, type ExportFormat } from "../exporting";
import type { Database } from "../schema";
import type { Caller } from "../store";
import { refuse } from "./refusal";
import { attempt, type ToolOutcome } from "./store";

/** The most bytes an answer carries: a bigger file is refused rather than cut. */
export const maxExportBytes = 700 * 1024;

export function exportTool(
  db: Database,
  caller: Caller,
  args: Record<string, unknown>,
): ToolOutcome {
  return attempt(() => {
    const { format = "docx", tab, title } = args;
    if (typeof format !== "string" || !(exportFormats as readonly string[]).includes(format))
      return refuse("bad_request", `format is ${exportFormats.join(", ")}.`);
    if (tab !== undefined && typeof tab !== "string")
      return refuse("bad_request", "tab is a tab's id.");
    if (title !== undefined && typeof title !== "string")
      return refuse("bad_request", "title names the file.");
    const exported = exportDoc(db, caller, format as ExportFormat, {
      ...(tab === undefined ? {} : { tab }),
      ...(title === undefined ? {} : { title }),
      // Refused from the stored sizes before any picture is read, rather than after the file is built.
      maxPictureBytes: maxExportBytes,
    });
    if (!exported.ok)
      return refuse(
        exported.error === "forbidden"
          ? "forbidden"
          : exported.error === "too-large"
            ? "too_large"
            : exported.message.startsWith("No tab")
              ? "tab_none"
              : "unavailable",
        exported.message,
        exported.error === "too-large" ? { limit: maxExportBytes } : undefined,
      );
    const { name, type, bytes } = exported.value;
    if (bytes.length > maxExportBytes)
      return refuse(
        "too_large",
        `The ${format} file is ${bytes.length} bytes, over the ${maxExportBytes} an answer carries; the page's Export menu downloads it whole.`,
        { limit: maxExportBytes },
      );
    return {
      ok: true,
      value:
        format === "docx"
          ? { name, type, size: bytes.length, base64: base64(bytes) }
          : { name, type, size: bytes.length, text: new TextDecoder().decode(bytes) },
    };
  });
}
