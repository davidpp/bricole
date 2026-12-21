# Rich blocks and chips

Every block here goes in `edit_doc` content like any other: as Markdown, or as a keyed block (a line `<?block key?>` in the Markdown, with `blocks.key` describing it). A chip is inline: its `<?block key?>` stands inside a sentence. Files come first: upload with the document’s `upload_file` tool, then cite the `file` id it answers.

## Blocks

| Block      | Markdown                                                                  | Keyed: `blocks.key`                                              |
| ---------- | ------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| image      | `![alt](blob/<file> "caption")` alone on its line                         | `{type: "image", file, alt?, caption?, width?, align?, crop?}`   |
| attachment | `[name](blob/<file>)` alone on its line                                   | `{type: "attachment", file}`: name and size come from the file   |
| chart      | a `chart` fence holding `{definition, sources, caption?, width?, align?}` | `{type: "chart", definition, sources, caption?, width?, align?}` |
| diagram    | a `mermaid` fence                                                         | `{type: "diagram", source, caption?, width?, align?}`            |
| formula    | a `latex` (or `math`) fence: display TeX                                  | Markdown only                                                    |
| CSV grid   | a `csv` fence: the first line names the columns; draws 500 rows, 100 cols | Markdown only                                                    |
| exhibit    | a `markdown` fence: shown rendered, kept as its source                    | Markdown only                                                    |
| prompt     | a `prompt` fence: a stored request readers copy; the page runs no model   | Markdown only                                                    |

- `width` is a percent of the text column from 10 to 100, or null for the natural width; `align` is `left`, `center` or `right`; `caption` at most 300 characters; `alt` at most 500.
- `crop` is `{x, y, w, h}`, each a fraction of the picture from 0 to 1.
- An image cites a picture: a PNG, JPEG, GIF or WebP, as its bytes say. Anything else goes in an attachment.
- Change a block's attributes with `set` on `{kind: "blocks", ids: [id]}`: an image's `file`, `alt`, `caption`, `width`, `align` and `crop`; an attachment's `name`; a chart's `definition`, `sources`, `caption`, `width` and `align`, or a `patch` (see [charts.md](charts.md)); a diagram's `caption`, `width` and `align`. A diagram's Mermaid and a formula's TeX are the block's text: `replace` with `{as: "text"}`, or the whole block.
- Charts: [charts.md](charts.md). A diagram is drawn by the page with Mermaid in its strict mode; a comment lands on the whole diagram, not on one label.

## Chips

| Chip     | Markdown                                 | Keyed                                                                             |
| -------- | ---------------------------------------- | --------------------------------------------------------------------------------- |
| person   | `[@Name](mention:act_…)`                 | `{type: "mention", person: "act_…", name}`                                        |
| date     | `[2026-12-11](date:2026-12-11)`          | `{type: "date", value: "YYYY-MM-DD"}`                                             |
| dropdown | `[Doing](dropdown:To%20do\|Doing\|Done)` | `{type: "dropdown", options: [...], value? \| index?}`                            |
| tab      | `[Plan](tab:<tab id>)`                   | `{type: "tab", tab}`: its title is filled from the tab                            |
| artifact | `[Title](bricole://art_…)`               | `{type: "artifact", ref: "bricole://art_…", title}`, a Bricole artifact reference |

A mention names a person by the act_ ID the host's `list_artifact_members` answers, and notifies no one. An artifact chip takes an artifact's ID as the host gives it (`art_` and 26 letters a–z or digits 2–7), optionally `/<key>` for one of its things, and anything else is refused (`invalid_doc`). A chip an older release stored with a looser ID still reads and moves with its block, but does not open. A share link's visitor reads the name without the ID. A dropdown holds 1 to 20 different options; chips down a table column usually share one list.

## Export

`export_doc` answers the document as Word (`format: "docx"`, every tab, base64) or one tab as `markdown`, `html` or `text`. Word keeps pictures and charts; a diagram is written as its Mermaid source and a formula as its TeX.
