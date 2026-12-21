# Comments and suggestions

## Comments

Comments on a document are the platform's: post them with the host's `add_comment` tool, read them with `list_comments`, resolve and reopen with `resolve_comment`. The document never stores or reads them.

To start a thread in the editor, select words and choose **Comment**. The host opens its composer on that passage. **Ask agent** creates a request that appears in `list_requests`.

- **Anchor on a block.** A comment's target is `{path: "/?tab=<tab id>", part: {element: "<block id>"}, label, text?}`, the block id as `read_doc` lists it, the label what a reader would call it (a heading's words, the start of a paragraph), and `text` a quote of 3 to 6 words in the block (`exact`, with up to 32 characters of `prefix` and `suffix`). The path names the tab: the comment shows on that tab, and once its block is gone it shows as no longer on the page.
- **A whole tab.** `part: {element: "tab-<tab id>"}` with the tab's title as the label.
- **A chart mark.** `part: {element: "<block id>~<series>~<x>"}`, the series name and the x value with spaces as `_`, each cut to 40 characters. A Mermaid diagram takes comments on its block only.
- **A suggestion.** `part: {element: "<suggestion id>"}`: talk on a suggestion is its own thread.
- **Replies, resolving.** Reply with `inReplyTo`. A thread a person wrote in is theirs to resolve: resolve your own, or one they asked you to.
- **Catch up by change number.** `list_comments` with `after: <seq>` answers every comment changed after it, in order; keep the last `seq` you read and start there next time.
- **`@agent`.** A person asks their agent in a comment by writing `@agent` and the request. Look for them with `list_comments` (unresolved, after your last `seq`), do what is asked (an edit is often best as a suggestion, `edit_doc` with `suggest: true`), and reply in the thread: a thread with your reply is answered. The page cannot see comments, so it does not list these; requests made from the page itself are in `list_requests` ([requests.md](requests.md)).
- **Limits** are the platform's: a body is at most 10,000 characters. Guests and agents show as the platform's actor kinds.

## Suggestions

A suggestion is words someone proposes to add or take out, held in the tab as marks until an editor decides. `read_doc`'s outline lists the tab's open ones: `suggestions: [{id, block, inserted, deleted, author, parts, version}]`: `block`, `inserted` and `deleted` are its words in this tab, `parts` (`[{tab, title, block, inserted, deleted}]`) its words in every tab that holds them, and `version` a fingerprint of those parts. A decision changes every part: read them all before you decide. In a block that holds one, the outline's `text` has both the suggested and the struck words; the Markdown view reads the block as before the suggestion.

- **Make one.** `edit_doc` with `suggest: true`: the call's ops run as usual, then their changes become one suggestion (one call, one card), answered as `suggestion: <id>`. Words only, inside blocks that exist: a new block, a block's type or attributes, formatting, pictures, files, charts and chips are refused with `suggest_shape`. If your access only suggests (a contributor), every `edit_doc` is a suggestion, and `create_doc`, uploads and restores are refused.
- **Edit around one.** A direct edit of a block holding an open suggestion is refused with `suggestion_pending`: decide it first, or suggest your change too.
- **Decide one.** `decide_suggestion {id, decision, version}`: `accept` (keeps its words, deletes the struck ones) and `reject` (takes it back) are an editor's or owner's, and name the `version` you read: if its words changed since, it is refused with `suggestion_changed` and `data.current`, the suggestion as it is now (`id`, `version`, and `parts` as `read_doc` lists them); read it, then decide again. `withdraw` is its author's and needs no version. A suggestion one call made over several tabs is decided in all of them at once, answered as `{rev, tabs}`. An accept is refused with `typed_in_deleted` when someone has written inside the struck words, in any of its tabs; then none changes.
- **A restore reopens.** Restoring a revision that holds a suggestion decided since brings it back open, still its author's.
