// The board's tools, as its POST /mcp lists them. Static and data-free on purpose: the build calls
// tools/list with no bindings to write the manifest's tools list, and a later
// platform probe does the same in an isolate with no database.
import { statuses } from "../items";

export type ToolAction = "data.read" | "data.write";

export type ToolDefinition = {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  _meta: { "bricole/action": ToolAction };
};

const status = { type: "string", enum: [...statuses] };

export const tools: readonly ToolDefinition[] = [
  {
    name: "read_items",
    title: "Read the board",
    description:
      "The board's items, oldest first, at most 200 a page: {items: [{key, title, owner, status, note, createdBy, createdAt, updatedAt}], nextCursor?}. " +
      `status is one of ${statuses.join(", ")}. owner and createdBy are act_ IDs; match them to names with the platform's people list. ` +
      "Give status for the items with that status, or nothing for all of them. When nextCursor is present, call again with it as cursor for the next page.",
    inputSchema: {
      type: "object",
      properties: {
        status: { ...status, description: "Only the items with this status." },
        cursor: { type: "string", description: "The nextCursor of the page before, unchanged." },
      },
      additionalProperties: false,
    },
    _meta: { "bricole/action": "data.read" },
  },
  {
    name: "upsert_items",
    title: "Add or update items",
    description:
      "Add items, or update ones you added, by key: {items: [{key, title, owner?, status?, note?}]}, 1 to 100 at a time. " +
      "A new item without status is todo. owner is the act_ ID of a person from the platform's list_artifact_members, never an agent, or null; the board checks only its form. " +
      "Whoever added an item may change its title, note and owner at any time. Its status moves only by its owner or the board's Owners, or by whoever added it while nobody owns it; resending the current status is not a move. " +
      "An update changes only the fields you send. All or nothing: if one item cannot be saved, none is. Answers {saved: [key]}.",
    inputSchema: {
      type: "object",
      properties: {
        items: {
          type: "array",
          minItems: 1,
          maxItems: 100,
          items: {
            type: "object",
            properties: {
              key: {
                type: "string",
                pattern: "^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$",
                description: "Your stable id for the item, such as flag-eu.",
              },
              title: { type: "string", minLength: 1, maxLength: 200 },
              owner: { type: ["string", "null"], pattern: "^act_[a-z2-7]{26}$" },
              status,
              note: { type: ["string", "null"], maxLength: 2000 },
            },
            required: ["key", "title"],
            additionalProperties: false,
          },
        },
      },
      required: ["items"],
      additionalProperties: false,
    },
    _meta: { "bricole/action": "data.write" },
  },
];
