# Editing a document

`edit_doc` applies 1 to 64 ops in order, all or nothing, as one new rev. Open pages receive the change as steps on the `doc` live channel and show it at once, without reloading. Every op is judged on the document as the ops before it in the call left it; guards are judged on the document as it stood before the call.

## Before you write

1. `read_doc` (kind `outline`) and read every block it lists under `instructions` first: they are the people's instructions for agents in this document, and they win over your defaults.
2. Note the `rev` the read answered, and each block's `h`.
3. Send one `edit_doc` per step the person should see arrive, each with its own `opId`. Every `create_doc` and `edit_doc` names one.

## Start a document

```json
{
  "title": "Pantry rota",
  "opId": "pantry-0001",
  "markdown": "# Pantry rota\n\nWho stocks the community pantry.\n\n<?block s1?>\n\n<?block s2?>\n",
  "blocks": {
    "s1": { "type": "pending", "intent": "Schedule: who stocks which week" },
    "s2": { "type": "pending", "intent": "Rules: what may be stocked" }
  }
}
```

`create_doc` answers `{rev, tab, blocks, pending: [{id, intent}]}`. A pending block shows the person its intent while it waits. Fill each one with a `replace` on its id; a pending block needs no guard. Or send `template` (`blank`, `plan`, `meeting-notes`, `brief`, `handbook`) and a title instead of Markdown.

On a document still as published, the skeleton replaces its starting content and names the first tab. On a document people have written in, `create_doc` is refused with `exists` unless `newTab: true`.

## Fill a section

```json
{
  "opId": "fill-0001",
  "ops": [
    {
      "op": "replace",
      "target": { "kind": "blocks", "ids": ["<pending id>"] },
      "with": {
        "as": "markdown",
        "content": "## Schedule\n\n| Week | Volunteer |\n| --- | --- |\n| 1 | Ada |"
      }
    }
  ]
}
```

## Targets

| Target                                                                           | Names                                                                                                                     |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `{kind: "blocks", ids}`                                                          | whole blocks, at any depth (a list item, a table cell's paragraph); each named once, never a container with what it holds |
| `{kind: "find", text, nth?, within?, parentId?, allowMultiple?, caseSensitive?}` | the quoted words; one match unless `nth` or `allowMultiple`                                                               |
| `{kind: "chars", block, start, end, text}`                                       | characters `start` to `end` of a block's own words (as `text` in a read counts them), quoted as `text`                    |
| `{kind: "cell", table, row, col}`                                                | one table cell, from 0; negative counts from the end                                                                      |
| `{kind: "row", table, row}`, `{kind: "column", table, col}`                      | a whole row or column                                                                                                     |
| `{kind: "root"}`                                                                 | the tab itself: `insert` at `start` or `end`                                                                              |

## Ops

| Op                                       | Does                                                                                                                                           |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `insert {target, side, source}`          | blocks `before` or `after` a block, at `start` or `end` of a container or the tab, words before or after a quote; a row or a column beside one |
| `replace {target, with}`                 | blocks with blocks, words with words (`as: "text"` keeps their formatting), a cell's content                                                   |
| `delete {target}`                        | blocks, words, a row or a column                                                                                                               |
| `move {target, to: {target, side}}`      | blocks to another place                                                                                                                        |
| `set {target, attrs}`                    | a block's attributes; `kind` turns it into another type, `heading` sets a level                                                                |
| `format {target, add, remove}`           | marks on words: `bold`, `italic`, `underline`, `strike`, `code`, `highlight` (`color`), `link` (`href`), `textColor` (`color`)                 |
| `wrap {target, in}` / `unwrap {target}`  | put blocks in a quote, callout, toggle, list or `instructions` block, or take them out                                                         |
| `join {target}`                          | merge adjacent blocks of one type                                                                                                              |
| `restore {rev}`                          | the tab as it stood at that rev, as new steps; alone in its call, with the call's `ifRev` the rev now                                          |
| `addTab {title, parent?, source?, lid?}` | a new tab, as a sub-tab of `parent`                                                                                                            |

An op may carry `lid`; later ops in the same call name what it wrote as `"$lid:<lid>"`.

## Guards

Writing over someone's whole block must show you read their newest words.

| Write                                                         | Carries                                                                 |
| ------------------------------------------------------------- | ----------------------------------------------------------------------- |
| a replace or delete of one block                              | `ifHash` (its `h`) and `ifRev` (the rev of your read)                   |
| several blocks, a cell's replace, or a row or column's delete | `ifRev`                                                                 |
| a pending block, or a block made earlier in this call         | nothing                                                                 |
| the person told you to overwrite                              | `force: true`, refused when someone else changed any of the blocks last |
| words found by `find`                                         | nothing: the quote is the guard                                         |
| a replace or delete of `chars`                                | `text`: the words from `start` to `end` as you read them                |
| an insert, a move, a format                                   | nothing                                                                 |

Offsets alone guard nothing: a person typing earlier in the block moves every character after it. So a `chars` replace or delete quotes the words it read. If they still stand at `start` to `end`, they go. If they moved, the one place in the block where they stand now goes instead. If they stand nowhere (`guard_mismatch`) or more than once (`crowded`), nothing lands, and `data.text` holds the block's words as they are.

```json
{
  "opId": "shorten-0001",
  "ops": [
    {
      "op": "replace",
      "target": {
        "kind": "chars",
        "block": "<id>",
        "start": 0,
        "end": 31,
        "text": "Who stocks the community pantry"
      },
      "with": { "as": "text", "content": "Who stocks the pantry" }
    }
  ]
}
```

`ifRev` alone on one block that someone else changed last is refused with `rev_alone`. A refusal's `data` holds the block as it stands, with its `h`, so you can compare and send again.

Each op lands as its own steps in the log, so a person typing elsewhere in the tab while your call runs keeps their words.

## Replays

Every write names an `opId`; a write without one is refused. The same `opId` with the same arguments changes nothing and answers the first answer with `replayed: true`, so a call whose answer was lost is safe to send again as it was. The same `opId` with other arguments is refused with `bad_request`: name each new call anew.

## Content

`{as: "markdown", content}` reads CommonMark and GFM, with the docs template's own forms: callouts as `> [!NOTE]`, agent instructions as `> [!AGENT]`, toggles as `<details>`, a pending block as `<!-- pending: intent -->` or a `<?block key?>` line with `blocks`. `{as: "text", content}` is plain words. `{as: "blocks", content}` is ProseMirror node JSON under `src/doc/schema.ts`, without ids.
