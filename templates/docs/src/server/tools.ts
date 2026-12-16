// The document's tools, as its POST /mcp lists them. Static and data-free on purpose: the build calls
// tools/list with no bindings to write the manifest's tool list. SKILL.md and its
// references say how to use them; the descriptions say what each takes and answers.
import { maxExportBytes } from "../agent/exporting";
import { maxPartBytes } from "../agent/files";
import { maxFileBytes } from "../files";
import { maxOps } from "../agent/ops";
import { templateNames } from "../agent/templates";

export type ToolAction = "data.read" | "data.write";

export type ToolDefinition = {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  _meta: { "bricole/action": ToolAction };
};

const opId = {
  type: "string",
  pattern: "^[A-Za-z0-9_-]{8,64}$",
  description:
    "Required: your name for this call, new for each call. Sent again with the same opId and the same arguments, the call changes nothing and answers its first answer with replayed: true, so a call whose answer was lost is safe to resend. The same opId with other arguments is refused.",
};

const source = {
  type: "object",
  description:
    'Content: {as: "markdown", content, blocks?} (a line <?block key?> alone stands for blocks.key, {type: "pending", intent}), {as: "text", content} (keeps the formatting of the words it replaces), or {as: "blocks", content: [ProseMirror node JSON]}.',
  properties: {
    as: { enum: ["markdown", "text", "blocks"] },
    content: {},
    blocks: { type: "object" },
  },
  required: ["content"],
};

export const tools: readonly ToolDefinition[] = [
  {
    name: "read_doc",
    title: "Read the document",
    description:
      "Reads the document. kind outline (the default): a tab's top-level blocks, each {id, type, h, text (first 120 characters), level?, intent?, items?, rows?, cols?}, at most 200 a page (complete:false and next.after to go on), with the tabs, the rev, and every instructions block for agents (read those first). " +
      "kind view: blocks in full by ids (or parentId), as markdown or blocks. kind search: text, answered as hits {tab, block, top, start, end, text} across the tabs or in one. " +
      "sinceRev: only what changed after that rev, per tab. atRev: the tab as it stood at that rev, with latest, the rev now. " +
      "Every block's h is its content hash, which edit_doc's ifHash names; rev is what ifRev names.",
    inputSchema: {
      type: "object",
      properties: {
        kind: { enum: ["outline", "view", "search"] },
        tab: { type: "string", description: "A tab id; the first tab by default." },
        after: { type: "string", description: "An outline's next.after, to read the next page." },
        ids: { type: "array", items: { type: "string" }, maxItems: 200 },
        parentId: {
          type: "string",
          description: "One block to view in full: a list, table or quote with what it holds.",
        },
        as: { enum: ["markdown", "blocks"] },
        text: { type: "string", description: "What a search looks for." },
        caseSensitive: { type: "boolean" },
        sinceRev: { type: "integer", minimum: 0 },
        atRev: { type: "integer", minimum: 1 },
      },
      additionalProperties: false,
    },
    _meta: { "bricole/action": "data.read" },
  },
  {
    name: "create_doc",
    title: "Start the document",
    description:
      "Starts the document with a skeleton in one call: a title and a pending block per section, each with its intent, which you then fill one call at a time while people watch. " +
      `Send markdown with <?block key?> lines and blocks {key: {type: "pending", intent}}, or a template (${templateNames.join(", ")}) and no markdown. ` +
      "On a document still as published, the skeleton replaces the starting content and its title names the first tab. On a document people have written in, it is refused with code exists unless newTab is true, which starts it in a new tab. " +
      "Answers {rev, tab, blocks (outline), pending: [{id, intent}]}: fill each pending id with edit_doc's replace.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", minLength: 1, maxLength: 120 },
        markdown: { type: "string" },
        blocks: { type: "object", description: 'Keyed blocks: {key: {type: "pending", intent}}.' },
        template: { enum: templateNames },
        newTab: { type: "boolean" },
        opId,
      },
      required: ["title", "opId"],
      additionalProperties: false,
    },
    _meta: { "bricole/action": "data.write" },
  },
  {
    name: "edit_doc",
    title: "Edit the document",
    description:
      `Applies 1 to ${maxOps} ops in order, all or nothing, as one rev that open pages see arrive. ` +
      "Ops: insert {target, side, source}, replace {target, with}, delete {target}, move {target, to: {target, side}}, set {target, attrs}, format {target, add, remove}, wrap {target, in}, unwrap {target}, join {target}, restore {rev} (alone, with the call's ifRev the rev now), addTab {title, parent?, source?, lid?}. " +
      'Targets: {kind: "find", text, nth?, within?, parentId?, allowMultiple?, caseSensitive?} (quoted words), {kind: "blocks", ids}, {kind: "cell" | "row" | "column", table, row, col}, {kind: "chars", block, start, end, text} (text quotes the characters you read there; a replace or delete needs it, and if they moved, their one place in the block is taken), {kind: "root"}. Name each block once, never a container and what it holds. ' +
      "A replace or delete of whole blocks carries ifHash (the block's h) and ifRev (the rev of the read that showed it), ifRev alone for several blocks or a cell, or force only when told to overwrite, refused on any block someone else changed last; a pending block's fill needs none. " +
      'An op may carry lid; later ops name what it wrote as "$lid:<lid>". answering: a request id this call answers. ' +
      "Answers {rev, ops: [{op, tab, wrote: [outline], removed?}], pending}. A refusal names a code and references/refusals.md#<code>.",
    inputSchema: {
      type: "object",
      properties: {
        ops: {
          type: "array",
          minItems: 1,
          maxItems: maxOps,
          items: {
            type: "object",
            properties: {
              op: {
                enum: [
                  "insert",
                  "replace",
                  "delete",
                  "move",
                  "set",
                  "format",
                  "wrap",
                  "unwrap",
                  "join",
                  "restore",
                  "addTab",
                ],
              },
              tab: { type: "string" },
              target: { type: "object" },
              side: { enum: ["before", "after", "start", "end"] },
              source,
              with: source,
              to: { type: "object" },
              attrs: { type: "object" },
              add: { type: "array", items: { type: "object" } },
              remove: { type: "array", items: { type: "object" } },
              in: { type: "object" },
              cells: { type: "array", items: { type: "string" } },
              rev: { type: "integer" },
              title: { type: "string" },
              parent: { type: "string" },
              lid: { type: "string" },
              ifHash: { type: "string" },
              ifRev: { type: "integer" },
              force: { type: "boolean" },
            },
            required: ["op"],
          },
        },
        tab: {
          type: "string",
          description: "The tab ops are on when they name none; the first tab by default.",
        },
        ifRev: { type: "integer", description: "The rev now, for a restore." },
        answering: {
          type: "string",
          description: "The id of the request this call answers; it is marked done.",
        },
        suggest: {
          type: "boolean",
          description:
            "true: the call's changes become one suggestion, struck and inserted words an editor accepts or rejects, answered as suggestion: its id. Words only, inside blocks that exist. Always on when your access only suggests.",
        },
        opId,
      },
      required: ["ops", "opId"],
      additionalProperties: false,
    },
    _meta: { "bricole/action": "data.write" },
  },
  {
    name: "decide_suggestion",
    title: "Accept, reject or withdraw a suggestion",
    description:
      "Decides one suggestion in every tab that holds it (read_doc's outline lists them as suggestions: [{id, block, inserted, deleted, author, parts, version}]). accept and reject are an editor's, and name the version you read: one changed since is refused with suggestion_changed and data.current, the suggestion as it is now: {id, version, parts}, each part {tab, title, block, inserted, deleted} as read_doc lists them. accept keeps its inserted words and deletes its struck ones, refused with typed_in_deleted when someone has written inside the struck words; reject takes it back. withdraw is its author's, and takes it back. Answers {rev, tabs}.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", pattern: "^s[a-z0-9]{10}$" },
        decision: { enum: ["accept", "reject", "withdraw"] },
        version: {
          type: "string",
          description:
            "The suggestion's version as read_doc listed it. Required to accept or reject.",
        },
      },
      required: ["id", "decision"],
      additionalProperties: false,
    },
    _meta: { "bricole/action": "data.write" },
  },
  {
    name: "list_requests",
    title: "List what you were asked from the page",
    description:
      "What the person you act for asked from the page: write at a line (kind write: fill the pending block named by block) or change selected words (kind edit: quote, start and end in block, maybe a preset). " +
      "Each request: {id, kind, text, preset?, tab, block, quote?, start?, end?, context: {mode, tab, rev, unsaved}, rev, at, state, now (the block as it stands)}. Only requests asked by the actor you call as show: the person whose connection you use. " +
      "Answer a request in place with edit_doc and answering: its id, or close it with close_request.",
    inputSchema: {
      type: "object",
      properties: { state: { enum: ["open", "all"] } },
      additionalProperties: false,
    },
    _meta: { "bricole/action": "data.read" },
  },
  {
    name: "close_request",
    title: "Close a request",
    description:
      "Marks an open request from the page done or declined, with a short note the person sees (at most 500 characters): say what you changed, or why you did not.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        state: { enum: ["done", "declined"] },
        note: { type: "string", maxLength: 500 },
      },
      required: ["id"],
      additionalProperties: false,
    },
    _meta: { "bricole/action": "data.write" },
  },
  {
    name: "upload_file",
    title: "Upload a file",
    description:
      `Stores an image (PNG, JPEG, GIF or WebP), an attachment, or a CSV a chart cites, in this document. Send base64, or text for a CSV or other text file, at most ${maxPartBytes} bytes per call; a bigger file goes in parts: the first with name and more: true, then each next with file (the id it answered) and offset (the size it answered, also in next), the last without more. A part sent again at the same offset, after a lost answer, changes nothing; a part at any other offset is refused. An upload left unfinished for a day is dropped. A file is at most ${maxFileBytes / 1024 / 1024} MiB and never changes. ` +
      "origin {tool, connector?, args?} records which tool call produced the bytes; readers see it as the data's provenance. " +
      'Answers {file, name, type, size, width, height, complete, cite, block}: cite the file in edit_doc as block {type: "image", file} or {type: "attachment", file}, as ![alt](blob/<file>) in Markdown, or as a chart source {kind: "file", file, columns?}. A picture\'s type is read from its bytes.',
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", maxLength: 200 },
        type: { type: "string", description: "A media type such as image/png or text/csv." },
        base64: { type: "string" },
        text: { type: "string" },
        more: { type: "boolean" },
        file: { type: "string", description: "The id the first part answered, to continue it." },
        offset: {
          type: "integer",
          minimum: 0,
          description: "Where a continuing part goes: the size the previous part answered.",
        },
        origin: {
          type: "object",
          properties: {
            tool: { type: "string" },
            connector: { type: "string" },
            args: { type: "object" },
          },
          required: ["tool"],
          additionalProperties: false,
        },
      },
      additionalProperties: false,
    },
    _meta: { "bricole/action": "data.write" },
  },
  {
    name: "export_doc",
    title: "Export the document",
    description: `The document as a file: docx (Word, every tab, pictures and charts included) as base64, or one tab (tab, else the first) as markdown, html or text. Answers {name, type, size, base64 | text}; a file over ${maxExportBytes} bytes is refused with too_large.`,
    inputSchema: {
      type: "object",
      properties: {
        format: { enum: ["docx", "markdown", "html", "text"] },
        tab: { type: "string" },
        title: {
          type: "string",
          description: "The file's name and the Word title; the first tab's title by default.",
        },
      },
      additionalProperties: false,
    },
    _meta: { "bricole/action": "data.read" },
  },
];
