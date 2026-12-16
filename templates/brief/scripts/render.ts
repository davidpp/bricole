// CommonMark to the brief's HTML. Each leaf block (a heading, a paragraph, a code block) is one
// element carrying comment anchor attributes: data-bricole-anchor, a key the platform never
// parses, and data-bricole-label, the name a comment shows for it. The SDK's annotator measures
// a comment's offsets over that element's text, so the text a reader selects is the element's.
import type { Element, ElementContent, Nodes as HastNodes, Properties } from "hast";
import { sanitize, type Schema } from "hast-util-sanitize";
import { toHtml } from "hast-util-to-html";
import { toString } from "hast-util-to-string";
import type { Definition, Nodes, PhrasingContent, RootContent } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";

/** The rendered body, and the document's title: its first level-one heading, if it has one. */
export type Rendered = { readonly html: string; readonly title: string | undefined };

/** A label is 1–200 UTF-16 units of plain text. */
const labelLength = 200;

// Exactly the elements this renderer emits. Raw HTML never reaches the tree; the sanitizer is a
// second line that also drops link and image URLs outside these protocols (javascript:, data:).
const schema: Schema = {
  tagNames: [
    "p",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "blockquote",
    "pre",
    "ul",
    "ol",
    "li",
    "hr",
    "a",
    "img",
    "em",
    "strong",
    "code",
    "br",
  ],
  attributes: {
    "*": ["dataBricoleAnchor", "dataBricoleLabel"],
    a: ["href", "title"],
    img: ["src", "alt", "title"],
    ol: ["start"],
    code: [["className", /^language-[\w-]+$/]],
  },
  protocols: { href: ["http", "https", "mailto"], src: ["http", "https"] },
  clobber: [],
  strip: ["script"],
};

/**
 * Renders CommonMark with every leaf block anchored as b1…bn in document order. A block's label
 * is the text of the heading it sits under (a heading labels itself); blocks before the first
 * heading take the title, or `fallbackLabel` without one. Raw HTML in the source is dropped,
 * block or inline.
 */
export function render(markdown: string, fallbackLabel: string): Rendered {
  const tree = fromMarkdown(markdown);
  const definitions = new Map<string, Definition>();
  collectDefinitions(tree, definitions);

  const first = tree.children.find((node) => node.type === "heading" && node.depth === 1);
  const title =
    first?.type === "heading"
      ? plain(sanitize(h("h1", {}, phrasing(first.children)), schema)) || undefined
      : undefined;
  let anchors = 0;
  let section = label(title ?? fallbackLabel);

  function anchor(element: Element, name: string): Element {
    anchors += 1;
    element.properties["dataBricoleAnchor"] = `b${anchors}`;
    element.properties["dataBricoleLabel"] = name;
    return element;
  }

  function flow(nodes: readonly RootContent[]): ElementContent[] {
    return nodes.flatMap((node): ElementContent[] => {
      switch (node.type) {
        case "heading": {
          const element = h(`h${node.depth}`, {}, phrasing(node.children));
          // The label is what a reader sees, so it comes from the sanitized element's text.
          const text = plain(sanitize(element, schema));
          if (text !== "") section = label(text);
          return [anchor(element, section)];
        }
        case "paragraph":
          return [anchor(h("p", {}, phrasing(node.children)), section)];
        case "code": {
          const lang = node.lang && /^[\w-]+$/.test(node.lang) ? node.lang : undefined;
          const props: Properties = lang ? { className: [`language-${lang}`] } : {};
          const code = h("code", props, [textNode(node.value)]);
          return [anchor(h("pre", {}, [code]), section)];
        }
        case "blockquote":
          return [h("blockquote", {}, flow(node.children))];
        case "list": {
          const props: Properties =
            node.ordered && node.start != null && node.start !== 1 ? { start: node.start } : {};
          const items = node.children.map((item) => h("li", {}, flow(item.children)));
          return [h(node.ordered ? "ol" : "ul", props, items)];
        }
        case "thematicBreak":
          return [h("hr", {}, [])];
        default:
          // html is never rendered; definitions only resolve references.
          return [];
      }
    });
  }

  function phrasing(nodes: readonly PhrasingContent[]): ElementContent[] {
    return nodes.flatMap((node): ElementContent[] => {
      switch (node.type) {
        case "text":
          return [textNode(node.value)];
        case "emphasis":
          return [h("em", {}, phrasing(node.children))];
        case "strong":
          return [h("strong", {}, phrasing(node.children))];
        case "inlineCode":
          return [h("code", {}, [textNode(node.value)])];
        case "break":
          // The newline keeps the break in the element's text content, where selections see it.
          return [h("br", {}, []), { type: "text", value: "\n" }];
        case "link":
          return [h("a", linkProps(node.url, node.title), phrasing(node.children))];
        case "linkReference": {
          const definition = definitions.get(node.identifier);
          const children = phrasing(node.children);
          return definition
            ? [h("a", linkProps(definition.url, definition.title), children)]
            : children;
        }
        case "image":
          return [h("img", imageProps(node.url, node.alt, node.title), [])];
        case "imageReference": {
          const definition = definitions.get(node.identifier);
          return definition
            ? [h("img", imageProps(definition.url, node.alt, definition.title), [])]
            : [];
        }
        default:
          // html is never rendered.
          return [];
      }
    });
  }

  const safe = sanitize({ type: "root", children: flow(tree.children) }, schema);
  return { html: toHtml(safe), title };
}

/**
 * Text fit for a label: whitespace collapsed, at most 200 UTF-16 units, never ending inside a
 * surrogate pair. An empty result is replaced by the caller.
 */
export function label(text: string): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  if (collapsed.length <= labelLength) return collapsed;
  let cut = labelLength - 1;
  // A high surrogate at the cut would leave its pair's other half behind.
  if (/[\uD800-\uDBFF]/.test(collapsed.charAt(cut - 1))) cut -= 1;
  return `${collapsed.slice(0, cut).trimEnd()}…`;
}

function plain(node: HastNodes): string {
  return toString(node).replace(/\s+/g, " ").trim();
}

// The parser keeps CR and CRLF line endings in values, but HTML parsing turns them into LF, so an
// element's text would be longer than the reader's DOM text.
function textNode(value: string): ElementContent {
  return { type: "text", value: value.replace(/\r\n?/g, "\n") };
}

function h(tagName: string, properties: Properties, children: ElementContent[]): Element {
  return { type: "element", tagName, properties, children };
}

function linkProps(href: string, title: string | null | undefined): Properties {
  return title ? { href, title } : { href };
}

function imageProps(
  src: string,
  alt: string | null | undefined,
  title?: string | null,
): Properties {
  return title ? { src, alt: alt ?? "", title } : { src, alt: alt ?? "" };
}

// CommonMark lets a definition sit inside a block quote or list item; the first one wins.
function collectDefinitions(node: Nodes, definitions: Map<string, Definition>): void {
  if (node.type === "definition" && !definitions.has(node.identifier))
    definitions.set(node.identifier, node);
  if ("children" in node) for (const child of node.children) collectDefinitions(child, definitions);
}
