// The app's tools: each entry is what tools/list shows plus `run`, which answers its calls, so a new
// tool is one entry here. Everything but `run` stays static and data-free: the build calls
// tools/list with no bindings to write the manifest's tools list, and a later
// platform probe does the same in an isolate with no database.
import { readPage, saveAndNotify } from "../todos";
import type { Tool } from "./mcp";

export const tools: readonly Tool[] = [
  {
    name: "read_todos",
    title: "Read todos",
    description:
      "The list's todos, oldest first, at most 200 a page: {todos: [{key, title, done, doneBy, doneAt, createdBy}], nextCursor?}. " +
      "doneBy and createdBy are act_ IDs; match them to names with the platform's people list. " +
      "When nextCursor is present, call again with it as cursor for the next page.",
    inputSchema: {
      type: "object",
      properties: {
        cursor: { type: "string", description: "The nextCursor of the page before, unchanged." },
      },
      additionalProperties: false,
    },
    _meta: { "bricole/action": "data.read" },
    run: (ctx, args) => {
      const page = readPage(ctx.db, ctx.caller, args["cursor"]);
      return page.ok ? { ok: true, value: { ...page.value } } : page;
    },
  },
  {
    name: "save_todos",
    title: "Add or rename todos",
    description:
      "Add todos, or rename existing ones, by key: {todos: [{key, title}]}, 1 to 100 at a time. " +
      "A key already saved keeps its tick and only takes the new title, so saving the same list twice adds nothing. " +
      "No tool ticks a todo: that happens on the page. All or nothing. Answers {saved: [key]}.",
    inputSchema: {
      type: "object",
      properties: {
        todos: {
          type: "array",
          minItems: 1,
          maxItems: 100,
          items: {
            type: "object",
            properties: {
              key: {
                type: "string",
                pattern: "^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$",
                description: "Your stable name for the todo, such as buy-stamps.",
              },
              title: { type: "string", minLength: 1, maxLength: 200 },
            },
            required: ["key", "title"],
            additionalProperties: false,
          },
        },
      },
      required: ["todos"],
      additionalProperties: false,
    },
    _meta: { "bricole/action": "data.write" },
    run: async (ctx, args) => {
      const saved = await saveAndNotify(ctx, args);
      return saved.ok ? { ok: true, value: { saved: saved.value } } : saved;
    },
  },
];
