# Refusals

A refused call changed nothing: no op in it landed. The answer is `{refused: {code, message, op?, data?, see}}` with `isError: true` over MCP, and `422 tool-error` with the same object under `detail` over HTTP. `op` is the index of the op that was refused, and `data` shows what stands there now, so you can usually send the call again at once with what it says.

## `bad_request`

The call does not read: a missing or mistyped field, an op name the tool does not know, a write without an `opId`, an `opId` outside 8 to 64 letters, digits, `_` or `-`, an `opId` sent before with other arguments (`data.rev` is the rev that call made: name the new call anew), a block named twice in one target or named with the container that holds it, content that does not read under the schema (an unknown node or mark, a pending intent over 500 characters), a link that is not http, https, mailto or `#<block id>`, a new tab under a sub-tab (tabs nest one level). The message names the field. Fix it and send again.

## `forbidden`

The person you act for may not write here: they read the document (a Viewer, or a share link's visitor), or a request belongs to someone else. Do not retry; tell the person.

## `unavailable`

The document is in a shape newer than this release reads, written before a rollback, so no write lands until a release that reads it is back; or its migrations did not run. Tell the person.

## `too_many`

Too many of something: more than 64 ops in a call (`data.dim` is `ops`), more than 2,000 blocks in a tab (`blocks`), or more than 16 marks added or removed by one `format` (`marks`). Split the call into several, each with its own `opId`.

## `too_large`

Something is over a size limit; `data.limit` names it. A request from the page carries more context than it may (8,000 characters of JSON). An `upload_file` call carries more than 700 KiB, or a file passes 10 MiB: send the bytes in parts. An `edit_doc` call writes a block past 64 KiB, even one a later op of the call removes: each step of an edit is one row of the document's log, so write it as several blocks. An `export_doc` answer would pass 700 KiB, counted before the file is built from the pictures it embeds: export the tab as `markdown` or `text`, which link pictures, or let a person download it from the page's Export menu.

## `tab_none`

No tab has that id. Read the outline: it lists the tabs.

## `block_gone`

No block with that id stands in the tab now: someone replaced or deleted it since your read, or the id belongs to another tab (name it with the op's `tab`). An outline's `after` that no longer stands answers this too: read from the start. Read the outline again and work from the ids it shows.

## `relative_id`

An id was cut short. Send each id whole, as a read printed it.

## `lid_none`

A `$lid:<name>` names nothing an earlier op in this call wrote. A `lid` lives only within its call, and only an op before the one that uses it can bind it.

## `id_taken`

The call would leave a block id twice in the document, in this tab or another. Leave ids out of new content; the document gives new blocks their own.

## `find_none`

The quoted words are not in the tab as written now, or `nth` is past the last match (`data.count`). Quote the words as they read now, with their exact spacing and punctuation, or search with `read_doc` kind `search` first.

## `crowded`

The quoted words stand more than once (`data.total`, and `data.places` lists them by block, start and end). Add `nth`, narrow with `within` or `parentId`, quote more words, or send `allowMultiple: true` to change every one. For `chars`, the quote no longer stands at `start` to `end` and stands several times in the block: `data.text` is the block's words now; send the `start` and `end` of the place you mean.

## `cell_none`

A cell, row or column address misses the table, or the address is missing: past its edge (`data` holds its `rows` and `cols`), inside a merged cell (address its top-left corner), or the block named as `table` is not a table.

## `merged_table`

Inserting or deleting a row or column through a merged cell would break the table. Edit its cells one at a time, or rebuild the table with a guarded replace.

## `missing_guard`

A write over someone's whole block carried no guard. For one block send `ifHash` (its `h` from the read) and `ifRev` (the `rev` of that read); for several blocks, a cell, or a row or column you delete, `ifRev`; `force: true` only when the person told you to overwrite. A pending block's fill and a block written earlier in the same call need none. A replace or delete of `chars` carries `text`, the words from `start` to `end` as you read them. `data` holds the block as it stands, with its `h`.

## `rev_alone`

`ifRev` without `ifHash` on one block that someone else changed last: the rev cannot prove you read their newest words. `data` shows them. Send `ifHash` too.

## `guard_mismatch`

The block changed after your read: its hash is not your `ifHash`, or it changed after your `ifRev`. For a cell, row or column, the table changed shape or that cell changed after your `ifRev`. For `chars`, the quoted `text` stands nowhere in the block now: `data.text` holds its words. `data.now` is the block as it stands, with its new `h`; for a table, `data` holds its rows, cols and cells. Read it, decide whether your change still holds, and send again with the new `h` and the current rev. Never retry with `force` to get past this.

## `force_over_another`

`force` alone on a block someone else wrote last. Compare their words in `data.now` with yours, then send `ifHash` and `ifRev` from the refusal.

## `stale_rev`

A `restore` came in a call whose `ifRev` is not the rev now. Restore writes over the whole tab, so it must name the rev it acts on. Read again and send the current rev.

## `wrong_place`

The op leaves a block where the schema does not let it stand: blocks inside a block that holds none (put them before or after it), a paragraph among a list's items, a table wrapped into a list item, a toggle whose first block is not a paragraph. The message names what did not fit. Choose another target or side.

## `not_text`

The op needs words and the target holds none of its own: a `chars` target on a table or a list, a `format` on a divider or a table, a `join` of anything but two paragraphs or headings.

## `not_inline`

Content inside a block's words, or a table cell's content, was more than plain paragraphs. Send text, or Markdown of one paragraph, with no headings, lists, tables or blank lines; to add blocks, use `insert`.

## `last_block`

The op would leave a tab with no block, or a table with no row or column. Replace the last block with an empty paragraph, or delete the whole table.

## `invalid_doc`

The tab the call leaves fails the document's own checks, the ones every page's write meets too: a table that is not a rectangle of cells, an attribute out of range. The message names the tab and the problem. Send content that fits, or read the block and work from what stands.

## `exists`

`create_doc` on a document people have written in. The skeleton would replace their work, so it is refused. Send `newTab: true` to start the skeleton in a new tab, or edit the document with `edit_doc`.

## `request_none`

No request with that id is open for the person you act for: it was closed already, or it is someone else's. List requests again.

## `chart_invalid`

The chart's definition or sources do not fit its grammar, or a `patch` does not apply. The message names the path and the fix, for example `definition.marks.0.type is bar, line, area or point, not pie.` Nothing landed. Correct that field and send the call again. Grammar: [charts.md](charts.md).

## `file_none`

A block cites a file this document does not hold, or a file still being uploaded, or an image cites a file that is not a picture. Upload the bytes with `upload_file` first, then cite the id it answers. A file that is not a PNG, JPEG, GIF or WebP goes in an attachment, not an image.

## `suggest_shape`

A suggestion changes only words inside blocks that exist. The call would add or remove a block, change a block's type or attributes, change formatting, or add or remove a picture, file, chart or chip. Nothing landed. Suggest the words alone, or ask an editor to make the rest. See [comments.md](comments.md#suggestions).

## `suggestion_pending`

The block holds a suggestion still open, and a direct edit would change words an editor has not decided on. Nothing landed. Decide it with `decide_suggestion` (or ask an editor to), or make your change a suggestion too with `suggest: true`. `data` names the block and the suggestion.

## `suggestion_none`

No suggestion with that id is in the document now: it was decided, withdrawn, or its words were deleted. Read the outline again for the open ones.

## `suggestion_changed`

The suggestion's words changed after the version you read: its author revised it, or someone edited what it strikes. Nothing landed. `data.current` is the suggestion as it is now: its `id`, `version` and `parts`, one `{tab, title, block, inserted, deleted}` per tab that holds it, as `read_doc` lists them. Read it, and decide again naming that version if you still mean to.

## `typed_in_deleted`

Someone has written inside the words this suggestion takes out, so accepting it would delete their words too. Reject it, or ask its author to suggest it again over the words as they are now.
