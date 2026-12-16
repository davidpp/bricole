---
version: 1
slug: "properties"
primary_target: "src/edge/shell/properties.ts"
related_targets:
  [
    "apps/host/src/edge/shell/home.ts",
    "apps/host/src/edge/shell/artifact.ts",
    "packages/shell/src/chrome/properties.ts",
    "packages/shell/src/admin/listing.ts",
  ]
---

# Artifact properties: chips, the library's filter, the Properties card

Mode: Operate. It is drawn in the library's world (`src-edge-shell-home-ts.md`) and adds no new visual language. The primitive: a host defines each key, which holds a list of strings on an artifact. A closed key holds option IDs and an open key holds text.

Written without a separate interview. The request and the properties primitive settle purpose, people and data; the assumptions below are marked as such and remain open until confirmed.

## Job and audience

- **A reader of the library** scans which artifacts are the team's, what kind each is, and where each stands. Then they narrow the library to one slice ("growth's canonical research") and send that link to someone.
- **A curator** (contributor, editor, owner) opens an artifact and classifies it: sets its status, adds a tag. Owners alone change a key that is set by `grants.manage`.
- **A viewer** sees an artifact's values and changes nothing.
- Agents classify through MCP. This UI is for the people who check and correct what the agents did.

Success: the library narrows in one Apply and stays narrowed on reload and in a sent link. A curator adds or removes a value without losing what they typed, and sees a refusal next to the control that caused it.

## Direction

The library's vocabulary carries properties without a new accent: round pills in caption type, hairlines and wash, green only for focus and links.

- **Property chips are links**, so they read as a second chip kind. A wash fill with no border keeps them apart from the outlined role chip, which is not a link.
- **Chips show the value only.** The key's name is in each chip's accessible name and in the overflow list. Assumed: a host's options are distinct enough to read alone, which is how Linear's labels work. If two keys share an option name, the overflow popover shows both keys.
- **The filter is a GET form.** Checkboxes named `property` with value `key=value`, `key` or `!key` serialize natively to the listing's repeated `property` parameter, with no script. An Apply button submits the form, never a change event.
- **The Properties card** hangs from a bar button beside Share and follows the Share card's anatomy: `cardHead`, then one section per key.

## States and ranges

- **Hosts.** 0 to 50 enabled keys. A closed key has up to 100 options. An open key has up to 100 values in use. An artifact holds 0 to 20 values per key, each value 1 to 100 characters.
- **No keys defined.** The library renders no filter control. The card appears only to a caller with `properties.write`, and says that a host admin defines keys from the CLI (`bunx bricole call define_property`) or with MCP `define_property`.
- **No values.**
  - A row shows no chip line.
  - A curator's card lists each key they may change, with "None yet".
  - A viewer gets no Properties button when the artifact holds nothing.
- **Many values.**
  - Each row or card shows its first 3 values, then a `+n` button with the accessible name "Show all n properties".
  - The button opens a popover that lists every key and value as filter links. It needs no script.
  - A chip is at most 12rem wide and ends in an ellipsis. The full text is in its accessible name and wraps in the popover, so nothing is reachable only by hovering.
- **Narrow screens.**
  - A list row's chips take their own line under the two-line phone layout.
  - The filter popover spans the window's width, less the gutters, below the toolbar.
  - Active filters wrap.
- **Filtered.**
  - Active filters are removable tokens ("Status: Draft ×") with a Clear filters link.
  - A count of what this page shows reads "12 artifacts match" or "20 shown, more on the next page", because the listing has no totals. It appears in visible text and in `<title>`, because a status region present at load is not announced.
- **Filtered-empty.**
  - Both sections empty under a filter: an empty state titled "No artifacts match these filters", with Clear filters. The page head, view switch and filter stay.
  - One section empty: "None of yours match these filters." or "Nothing shared with you matches these filters."
- **Stale links.** A filter naming a key the host doesn't define, a disabled key or an unknown option still renders as a removable token. The key or ID is shown in mono, and the page never fails.
- **Disabled key or option.**
  - Its values render, are filterable and are removable.
  - It is not offered for new values: no add control on a disabled key, and no disabled option in a select.
  - The filter lists a disabled option only when it is active, labelled "disabled".
  - The card notes a disabled key with "Takes no new values."
- **Viewer read-only.** Chips only, no remove buttons, no controls.
- **Pending write.**
  - The added value appears at once as a dimmed chip marked "Saving".
  - A removed value dims with its remove button disabled.
  - The key's control is disabled until the host answers, and the card reconciles to the values in the host's answer.
- **Denied (403 `forbidden`).** The pending change rolls back and the key says, in place, "Your role here doesn't allow changing {Key}. Ask an owner." The typed text stays in the field. A stale session (403 `csrf`) says "Your sign-in changed since this page loaded. Reload it and try again."
- **Refused (400).** The host's own message, which names what the key accepts, shows under the control. The control gets `aria-invalid` and `aria-describedby`, and the text stays.
- **Gone (404).** "This artifact is no longer shared with you. Reload to check."
- **Offline or host error.** "Couldn't reach Bricole. Your change wasn't saved; try again." The text stays.
- **No JavaScript.**
  - The library's chips, tokens and filter form work in full.
  - The card shows values, with its controls disabled, as the listing filter's field is before its script loads.

## Interaction and accessibility

- **Filter form.**
  - It sits in a `<search>` landmark, with a fieldset and legend per key, and an "Is not set" checkbox per key, which is the `!key` filter for finding what nobody has classified.
  - A popover that can't anchor sits below the bar.
  - Escape closes it, and the native popover returns focus to the button.
  - The "Filter" button names its active count: "Filter, 2 active".
- **Card writes.**
  - Each key is its own `<form>` with an Add or Set button, so Enter submits natively and stays IME-safe.
  - An open key's input uses a `datalist` of the values in use, with `maxlength=100` and `autocomplete=off`.
  - Remove is a button with the name "Remove {value} from {Key}".
  - One write per key at a time.
  - A `role="status"` line in the card announces each success. A failure goes to the key's error line, which `aria-describedby` links to the control.
- **Focus.** The two-ring focus on every control. A chip link uses the 2px outline. A chip or `+n` inside a row sits above the row link's overlay.

## Constraints and open decisions

- **Data.** Every value is text written by an agent or a person, so it is escaped. The card's data reaches the client as JSON in a `<script type="application/json">`, with `<` escaped.
- **Copy.** It follows DESIGN.md's voice: plain verbs, sentence case, no tracked uppercase.
- **Search.** The page's rows carry no chips in this slice (the request says "only if").
- **Open.** A key's order is the order of `list_properties`. Values keep the artifact's stored order.
