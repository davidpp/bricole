// What an agent sends as content: Markdown (with `<?block key?>` lines for the pending blocks a
// `blocks` map names), plain text, or blocks as ProseMirror JSON. Every block it makes gets a new
// id; JSON may name its own, which must be new to the document.
import { Fragment, type Mark, type Node } from "prosemirror-model";
import { checkChart } from "../doc/chart";
import { fromMarkdown } from "../doc/markdown";
import {
  actorPattern,
  idPattern,
  identified,
  maxChipText,
  maxIntent,
  newId,
  schema,
} from "../doc/schema";
import { refuse } from "./refusal";

export type Source = {
  as: "markdown" | "text" | "blocks";
  content: unknown;
  /** Blocks and chips a `<?block key?>` in Markdown stands for, by key: `{type, …}`. */
  blocks?: unknown;
};

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** Reads `{as, content, blocks?}`, or refuses it. */
export function readSource(value: unknown, what: string): Source {
  const source = record(value);
  const as = source?.["as"] ?? "markdown";
  if (source === undefined || (as !== "markdown" && as !== "text" && as !== "blocks"))
    return refuse("bad_request", `${what} is {as: "markdown" | "text" | "blocks", content}.`);
  const content = source["content"];
  if (as === "blocks" ? !Array.isArray(content) : typeof content !== "string")
    return refuse(
      "bad_request",
      `${what}.content is ${as === "blocks" ? "a list of blocks as JSON" : "a string"}.`,
    );
  return { as, content, ...(source["blocks"] === undefined ? {} : { blocks: source["blocks"] }) };
}

/** Who the call acts for, so `{type: "mention", user: "me"}` names them. */
export type Me = { id: string; name: string };

const keyedTypes =
  "pending, mention, date, dropdown, tab, artifact, image, attachment, chart or diagram";

/** One keyed block or chip, as `blocks.<key>` describes it; refuses what does not fit. */
function keyedNode(key: string, entry: Record<string, unknown>, me: Me | undefined): Node {
  const where = `blocks.${key}`;
  const make = (name: string, attrs: Record<string, unknown>, content?: Node[]) => {
    try {
      const node = schema.nodes[name]!.create(attrs, content);
      node.check();
      return node;
    } catch (error) {
      return refuse(
        "bad_request",
        `${where} does not fit a ${name}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  };
  const pick = (...names: string[]) =>
    Object.fromEntries(
      names.filter((name) => entry[name] !== undefined).map((name) => [name, entry[name]]),
    );
  const extra = Object.keys(entry).find(
    (name) => !["type", ...(keyedFields[String(entry["type"])] ?? [])].includes(name),
  );
  if (extra !== undefined && keyedFields[String(entry["type"])] !== undefined)
    return refuse("bad_request", `${where}.${extra} is not a field of a ${String(entry["type"])}.`);
  switch (entry["type"]) {
    case "pending": {
      const intent = entry["intent"];
      if (typeof intent !== "string" || intent.trim() === "" || intent.length > maxIntent)
        return refuse(
          "bad_request",
          `${where}.intent says what will stand there, 1 to ${maxIntent} characters.`,
        );
      return make("pending", { id: newId(), intent: intent.trim() });
    }
    case "mention": {
      if (entry["user"] === "me") {
        if (me === undefined)
          return refuse(
            "bad_request",
            `${where}: "me" names the person you act for, and there is none.`,
          );
        return make("mention", { person: me.id, name: me.name.slice(0, maxChipText) });
      }
      if (!actorPattern.test(String(entry["person"])) || typeof entry["name"] !== "string")
        return refuse(
          "bad_request",
          `${where} is {type: "mention", user: "me"}, or {person: "act_…", name} with an act_ ID list_artifact_members answered.`,
        );
      return make("mention", { person: entry["person"], name: entry["name"] });
    }
    case "date":
      return make("date", { value: entry["value"] });
    case "dropdown": {
      const options = entry["options"];
      const index = entry["index"];
      const value =
        typeof index === "number" && Array.isArray(options)
          ? (options[index] ?? null)
          : (entry["value"] ?? null);
      return make("dropdown", { options, value });
    }
    case "tab":
      // The title is filled from the tab when the call's ops are done.
      return make("tab_link", { tab: entry["tab"], title: "" });
    case "artifact":
      return make("artifact_link", { ref: entry["ref"], title: entry["title"] ?? "" });
    case "image":
      return make("image", {
        id: newId(),
        ...pick("file", "alt", "caption", "width", "align", "crop"),
      });
    case "attachment":
      // Its name and size are filled from the file when the call's ops are done.
      return make("attachment", { id: newId(), file: entry["file"], name: "file", size: 0 });
    case "chart": {
      const problem = checkChart(entry["definition"], entry["sources"]);
      if (problem !== undefined) return refuse("chart_invalid", `${where}: ${problem}`);
      return make("chart", {
        id: newId(),
        ...pick("definition", "sources", "caption", "width", "align"),
      });
    }
    case "diagram": {
      const source = entry["source"];
      if (typeof source !== "string" || source.trim() === "")
        return refuse("bad_request", `${where}.source is the diagram's Mermaid source.`);
      return make("diagram", { id: newId(), ...pick("caption", "width", "align") }, [
        schema.text(source),
      ]);
    }
    default:
      return refuse("bad_request", `${where}.type is ${keyedTypes}.`);
  }
}

/** The fields each keyed type takes besides `type`. */
const keyedFields: Record<string, string[]> = {
  pending: ["intent"],
  mention: ["user", "person", "name"],
  date: ["value"],
  dropdown: ["options", "value", "index"],
  tab: ["tab"],
  artifact: ["ref", "title"],
  image: ["file", "alt", "caption", "width", "align", "crop"],
  attachment: ["file"],
  chart: ["definition", "sources", "caption", "width", "align"],
  diagram: ["source", "caption", "width", "align"],
};

/** The blocks and chips a `blocks` map names, each made fresh wherever its key stands. */
function keyedBlocks(map: unknown, markdown: string, me?: Me): Map<string, () => Node> {
  const keyed = new Map<string, () => Node>();
  const entries = map === undefined ? {} : record(map);
  if (entries === undefined) return refuse("bad_request", "blocks maps a key to a block.");
  for (const [key, value] of Object.entries(entries)) {
    const entry = record(value);
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(key))
      return refuse("bad_request", `The block key ${key} is 1 to 40 letters, digits, _ or -.`);
    if (entry === undefined)
      return refuse("bad_request", `blocks.${key} is {type, …}: one of ${keyedTypes}.`);
    // Made once now, so a bad entry is refused even before its place is read.
    const first = keyedNode(key, entry, me);
    if (!markdown.includes(`<?block ${key}?>`))
      return refuse(
        "bad_request",
        `blocks.${key} is never placed: put <?block ${key}?> where it stands, a block alone on its line.`,
      );
    let used = false;
    keyed.set(key, () => {
      if (!used) {
        used = true;
        return first;
      }
      return keyedNode(key, entry, me);
    });
  }
  for (const match of markdown.matchAll(/<\?block ([^?]*)\?>/g)) {
    const key = match[1] ?? "";
    if (!keyed.has(key))
      return refuse("bad_request", `<?block ${key}?> stands for nothing: blocks has no ${key}.`);
  }
  return keyed;
}

/** Gives every identified node without an id a new one. */
function withIds(node: Node): Node {
  const content: Node[] = [];
  node.forEach((child) => content.push(withIds(child)));
  const attrs =
    identified.has(node.type.name) && node.attrs["id"] === null
      ? { ...node.attrs, id: newId() }
      : node.attrs;
  if (node.isText) return node;
  return node.type.create(attrs, Fragment.from(content), node.marks);
}

/** Blocks from a source, as top-level nodes, every one with an id. */
export function sourceBlocks(source: Source, me?: Me): Node[] {
  let doc: Node;
  if (source.as === "markdown") {
    const markdown = source.content as string;
    doc = fromMarkdown(markdown, keyedBlocks(source.blocks, markdown, me));
  } else if (source.as === "text") {
    const paragraphs = (source.content as string).split(/\n{2,}/);
    doc = schema.nodes["doc"]!.create(
      null,
      paragraphs.map((text) =>
        schema.nodes["paragraph"]!.create({ id: newId() }, inlineText(text)),
      ),
    );
  } else {
    try {
      doc = withIds(schema.nodeFromJSON({ type: "doc", content: source.content }));
      doc.check();
    } catch (error) {
      return refuse(
        "bad_request",
        `A block does not fit the document's schema: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    doc.descendants((node) => {
      const id = node.attrs["id"];
      if (identified.has(node.type.name) && (typeof id !== "string" || !idPattern.test(id)))
        refuse("bad_request", "A block id is 1 to 40 letters, digits, _ or -.");
      return true;
    });
  }
  const out: Node[] = [];
  doc.forEach((block) => out.push(block));
  return out;
}

/** Plain text as inline content: a newline is a line break. */
export function inlineText(text: string, marks: readonly Mark[] = []): Node[] {
  const out: Node[] = [];
  text.split("\n").forEach((line, i) => {
    if (i > 0) out.push(schema.nodes["hard_break"]!.create());
    if (line !== "") out.push(schema.text(line, marks));
  });
  return out;
}

/**
 * A source as inline content, for a replace or insert inside a block's words. Text keeps the marks
 * of the words it replaces; Markdown must be one paragraph.
 */
export function sourceInline(source: Source, marks: readonly Mark[], me?: Me): Node[] {
  if (source.as === "text") return inlineText(source.content as string, marks);
  const blocks = sourceBlocks(source, me);
  const [only] = blocks;
  if (blocks.length !== 1 || only === undefined || only.type.name !== "paragraph")
    return refuse(
      "not_inline",
      "Content inside a block's words is text, or Markdown of one paragraph: no headings, lists or blank lines.",
    );
  const out: Node[] = [];
  only.forEach((child) => out.push(child));
  return out;
}
