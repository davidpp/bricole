# Requests from the page

People ask their own agent from the page, and the document stores the request; the app has no model and calls nothing outside. You answer it the next time you work for that person.

| Asked by                                                        | Becomes                                                                                        |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| typing `@agent` and what to write on an empty line, then Enter  | a pending block with those words as its intent, and a request of kind `write` naming the block |
| selecting words, then **Ask agent** with a sentence or a preset | a request of kind `edit` with the block, the quote and its `start` and `end`                   |

Presets: `suggest` (suggest edits), `shorter`, `longer`, `simpler`, `polish`, `emoji`. A request's `text` holds the person's words, or the preset's.

`list_requests` answers only the requests asked by the actor you call as (the person, when you use their connection), open ones by default (`state: "all"` for every one). Each carries `context: {mode, tab, rev, unsaved}`, what the page showed when it asked, and `now`, the block as it stands. If the block changed since, judge the request against `now`.

Answer a request where it was asked:

- **write:** `edit_doc` with a `replace` of the pending block named by `block`, and `answering: "<request id>"`. The request is marked done in the same rev.
- **edit:** `edit_doc` with a `replace` on `{kind: "chars", block, start, end, text: quote}` and `answering`. The quote is the guard: if the person typed before it since, its one place in the block is taken; if its words changed or stand twice, nothing lands, and `data.text` shows the block now, so judge the request against that.
- **declined, or nothing to change:** `close_request` with `state: "declined"` and a note the person sees, at most 500 characters.

Only an open request is answered. Once it is done or declined, `answering` it or closing it again is refused with `request_none`, and the edit sent with it does not land. Closing a request takes write access to the document, as answering it does.

The page shows the person each change of their requests' state through the `requests` live channel, which carries only `{request, state}`, never their words.

## When the page was suggesting

`context.mode` is the mode the page was in when the request was made, kept with the request; an older request can carry a mode the page no longer offers. When it is `suggest`, answer with `edit_doc` and `suggest: true`, so your change arrives as a suggestion for an editor or owner to accept or reject; its author can withdraw it ([comments.md](comments.md#suggestions)). If your access only suggests, every edit is one anyway. Today's page asks only from an editor's or owner's page, which writes.
