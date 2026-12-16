// The toolbar's panels. Document holds the open tab's versions and the exports: the open tab as
// Markdown, HTML or text, or printed (the browser's print dialog saves a PDF, on letter or A4), and
// the whole document, every tab, as Word, which the server builds with its pictures. The page menu,
// an overflow shown to editors, holds the Markdown source and the document's fonts, width and
// language for everyone. The title, sharing and who has access are the host bar's, above the frame,
// so nothing here repeats them.
import {
  ChevronDown,
  Code2,
  Ellipsis,
  File,
  FileClock,
  FileDown,
  FileCode2,
  FileText,
  FileType2,
  Printer,
} from "lucide-react";
import type { Node } from "prosemirror-model";
import { useId, useRef, useState } from "react";
import { type Font, fontNames, fonts, isLang, type Settings } from "../doc/document";
import { toHtml, toText } from "../doc/export";
import { toMarkdown } from "../doc/markdown";

export const fileName = (title: string) =>
  title
    .normalize("NFKD")
    .replace(/[^\w\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .toLowerCase()
    .slice(0, 60) || "document";

export function download(name: string, type: string, data: BlobPart) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// The server's export, fetched rather than linked: a refusal answers JSON, which a plain download
// link would save as the .docx. The file is named as the server's Content-Disposition names it.
async function exportWord(
  fallback: string,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const unreachable = "The document did not answer. Try again in a moment.";
  const response = await fetch("api/export?format=docx", {
    cache: "no-store",
  }).catch(() => null);
  if (response === null) return { ok: false, message: unreachable };
  if (!response.ok) {
    const body: unknown = await response.json().catch(() => ({}));
    const { message } = (body ?? {}) as { message?: unknown };
    return {
      ok: false,
      message: typeof message === "string" ? message : unreachable,
    };
  }
  const blob = await response.blob().catch(() => null);
  if (blob === null) return { ok: false, message: unreachable };
  const disposition = response.headers.get("content-disposition") ?? "";
  const encoded = /filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1];
  let name = fallback;
  try {
    if (encoded) name = decodeURIComponent(encoded);
  } catch {}
  download(name, blob.type || "application/octet-stream", blob);
  return { ok: true };
}

export function DocMenu({
  title,
  tabTitle,
  doc,
  settings,
  versionsOpen,
  onVersions,
  onExportRefused,
}: {
  /** The artifact's title, which names the exported files; the host bar shows it. */
  title: string;
  tabTitle: string;
  doc: Node | undefined;
  settings: Settings;
  versionsOpen: boolean;
  onVersions: () => void;
  /** Why the Word export was refused, or "" once one succeeds, clearing that notice. */
  onExportRefused: (message: string) => void;
}) {
  const panel = useId();
  const ref = useRef<HTMLDivElement>(null);
  const [exporting, setExporting] = useState(false);
  const name = fileName(tabTitle && tabTitle !== title ? `${title} ${tabTitle}` : title);
  const run = (action: () => void) => () => {
    ref.current?.hidePopover();
    if (doc) action();
  };
  return (
    <>
      <button type="button" className="bar-button doc-menu" popoverTarget={panel}>
        <File size={15} aria-hidden="true" />
        <span className="label">Document</span>
        <ChevronDown size={14} aria-hidden="true" />
      </button>
      <div id={panel} ref={ref} popover="auto" className="panel doc-panel">
        <div className="panel-items">
          <button
            type="button"
            aria-pressed={versionsOpen}
            onClick={() => {
              ref.current?.hidePopover();
              onVersions();
            }}
          >
            <FileClock size={15} aria-hidden="true" /> Versions
          </button>
        </div>
        <hr />
        <p className="panel-note">
          Export the open tab, {tabTitle ? `“${tabTitle}”` : "as it is now"}
        </p>
        <div className="panel-items">
          <button
            type="button"
            onClick={run(() => doc && download(`${name}.md`, "text/markdown", toMarkdown(doc)))}
          >
            <FileCode2 size={15} aria-hidden="true" /> Markdown <span className="hint">.md</span>
          </button>
          <button
            type="button"
            onClick={run(
              () =>
                doc &&
                download(`${name}.html`, "text/html", toHtml(doc, tabTitle || title, settings)),
            )}
          >
            <FileType2 size={15} aria-hidden="true" /> Web page <span className="hint">.html</span>
          </button>
          <button
            type="button"
            onClick={run(() => doc && download(`${name}.txt`, "text/plain", toText(doc)))}
          >
            <FileText size={15} aria-hidden="true" /> Plain text <span className="hint">.txt</span>
          </button>
          <hr />
          <button type="button" onClick={run(() => requestAnimationFrame(() => print()))}>
            <Printer size={15} aria-hidden="true" /> Print or save as PDF
          </button>
        </div>
        <hr />
        <p className="panel-note">Export the whole document</p>
        <div className="panel-items">
          <button
            type="button"
            aria-busy={exporting}
            disabled={exporting}
            onClick={() => {
              ref.current?.hidePopover();
              setExporting(true);
              void exportWord(`${fileName(title)}.docx`).then((done) => {
                setExporting(false);
                onExportRefused(done.ok ? "" : done.message);
              });
            }}
          >
            <FileDown size={15} aria-hidden="true" /> Word, every tab{" "}
            <span className="hint">{exporting ? "Preparing…" : ".docx"}</span>
          </button>
        </div>
        <hr />
        {/* What each role does in this document; who holds which is the host's Share, above. */}
        <p className="panel-note doc-roles">
          Editors and owners write and decide suggestions. Contributors comment and suggest: their
          edits arrive as suggestions. Viewers read. Roles are given in Share, above the document.
        </p>
      </div>
    </>
  );
}

const languages: [string, string][] = [
  ["en", "English"],
  ["fr", "Français"],
  ["fr-CA", "Français (Canada)"],
  ["es", "Español"],
  ["de", "Deutsch"],
  ["pt", "Português"],
  ["it", "Italiano"],
  ["nl", "Nederlands"],
  ["ja", "日本語"],
  ["zh", "中文"],
];

/**
 * The overflow shown to editors: the open tab's Markdown source, then the document's fonts, width
 * and language, which change it for everyone. The button stays pressed while the source is open.
 */
export function PageMenu({
  settings,
  onChange,
  source,
  sourceBlocked,
  onSource,
}: {
  settings: Settings;
  onChange: (next: Partial<Settings>) => void;
  /** Whether the Markdown source view is open. */
  source: boolean;
  /** Why the source cannot open now, or "" when it can. */
  sourceBlocked: string;
  onSource: () => void;
}) {
  const panel = useId();
  const lang = useId();
  const blocked = useId();
  const ref = useRef<HTMLDivElement>(null);
  const [draftLang, setDraftLang] = useState(settings.lang);
  const fontField = (label: string, key: "textFont" | "headingFont") => (
    <label className="field">
      <span>{label}</span>
      <select
        value={settings[key]}
        onChange={(event) => onChange({ [key]: event.target.value as Font })}
      >
        {(Object.keys(fonts) as Font[]).map((font) => (
          <option key={font} value={font} style={{ fontFamily: fonts[font] }}>
            {fontNames[font]}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <>
      <button
        type="button"
        className="icon-button"
        popoverTarget={panel}
        aria-label="Page and Markdown"
        title="Page and Markdown"
        data-active={source}
      >
        <Ellipsis size={16} aria-hidden="true" />
      </button>
      <div
        id={panel}
        ref={ref}
        popover="auto"
        className="panel bar-panel more-panel"
        onToggle={(event) => event.newState === "open" && setDraftLang(settings.lang)}
      >
        <div className="panel-items">
          <button
            type="button"
            aria-pressed={source}
            disabled={!source && sourceBlocked !== ""}
            aria-describedby={!source && sourceBlocked ? blocked : undefined}
            onClick={() => {
              ref.current?.hidePopover();
              onSource();
            }}
          >
            <Code2 size={15} aria-hidden="true" /> Markdown source
            <span className="hint">.md</span>
          </button>
        </div>
        {!source && sourceBlocked && (
          <p className="panel-note" id={blocked}>
            {sourceBlocked}
          </p>
        )}
        <hr />
        <div className="page-panel">
          <p className="panel-note">Page, for everyone who opens this document</p>
          {fontField("Text font", "textFont")}
          {fontField("Heading font", "headingFont")}
          <fieldset className="field">
            <legend>Width</legend>
            <div className="segmented" role="group" aria-label="Width">
              <button
                type="button"
                aria-pressed={!settings.wide}
                onClick={() => onChange({ wide: false })}
              >
                Normal
              </button>
              <button
                type="button"
                aria-pressed={settings.wide}
                onClick={() => onChange({ wide: true })}
              >
                Wide
              </button>
            </div>
          </fieldset>
          <label className="field">
            <span>Language</span>
            <input
              list={lang}
              value={draftLang}
              spellCheck={false}
              aria-describedby={`${lang}-note`}
              aria-invalid={!isLang(draftLang)}
              onChange={(event) => {
                setDraftLang(event.target.value);
                if (isLang(event.target.value)) onChange({ lang: event.target.value });
              }}
            />
            <datalist id={lang}>
              {languages.map(([code, label]) => (
                <option key={code} value={code}>
                  {label}
                </option>
              ))}
            </datalist>
            <small id={`${lang}-note`}>
              {isLang(draftLang)
                ? "Spelling and screen readers use it."
                : "A language tag, such as en or fr-CA."}
            </small>
          </label>
        </div>
      </div>
    </>
  );
}
