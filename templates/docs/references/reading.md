# Reading a document

`read_doc` reads without changing anything. Every answer carries `rev`, the document's revision, which `edit_doc`'s `ifRev` names.

| kind                 | Send                                                | Answers                                                                                                                                                                                                                                                             |
| -------------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `outline` (default)  | `tab?`, `after?`                                    | the tabs, the tab's top-level blocks as `{id, type, h, text, level?, intent?, items?, rows?, cols?}` (`text` is the first 120 characters), at most 200 a page with `complete` and `next.after`, and `instructions`: every block of instructions for agents, in full |
| `view`               | `ids` or `parentId`, `as?` (`markdown` or `blocks`) | those blocks in full, with their `h`                                                                                                                                                                                                                                |
| `search`             | `text`, `tab?`, `caseSensitive?`                    | `hits: [{tab, block, top, start, end, text}]`, `block` the innermost block holding the words and `top` its top-level block                                                                                                                                          |
| any, with `sinceRev` | a rev you read before                               | per tab, blocks added or changed, ids removed, and the order now                                                                                                                                                                                                    |
| any, with `atRev`    | a past rev                                          | the tab as it stood then, with `latest`, the rev now                                                                                                                                                                                                                |

`h` is a block's content hash: the same words and attributes always give the same `h`. A table's outline gives `rows` and `cols`; a list's gives `items`; a pending block's gives `intent`. Inline content a block holds besides text (a hard break) counts as one character, U+FFFC, so `chars` offsets match what `text` shows.

Read the outline first, then `view` only the blocks you will change. Read `instructions` before every first write in a document.
