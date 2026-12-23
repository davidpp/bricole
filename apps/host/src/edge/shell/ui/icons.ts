/** Line icons for the host's controls, one stroke weight, drawn at 16px. */
export const icons = {
  comments: `<svg class="icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 3.5h11v7.5H6.5L3.5 13.5v-2.5h-1z"/></svg>`,
  people: `<svg class="icon" viewBox="0 0 16 16" aria-hidden="true"><circle cx="6" cy="5.5" r="2.25"/><path d="M1.75 13c.5-2.4 2.1-3.75 4.25-3.75s3.75 1.35 4.25 3.75"/><path d="M10.5 3.4a2.25 2.25 0 0 1 0 4.2M11.75 9.6c1.3.45 2.15 1.6 2.5 3.4"/></svg>`,
  // A plug: connect an agent to this artifact's own server.
  plug: `<svg class="icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 1.75v3M10 1.75v3M4.25 4.75h7.5v2.5a3.75 3.75 0 0 1-7.5 0zM8 11v3.25"/></svg>`,
  close: `<svg class="icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg>`,
  // Back to the page a page sits inside.
  back: `<svg class="icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M9.5 3.5 5 8l4.5 4.5"/></svg>`,
  // A disclosure; the page turns it a quarter while its row is open.
  chevron: `<svg class="icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 3.5 10.5 8 6 12.5"/></svg>`,
  // A link that leaves Bricole for another site, in a new tab.
  external: `<svg class="icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M9.5 2.5h4v4M13.5 2.5 7.5 8.5M11.5 9.5v3a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1h3"/></svg>`,
  search: `<svg class="icon" viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="4.25"/><path d="m10.25 10.25 3.25 3.25"/></svg>`,
  // A padlock: an artifact's address, open only to the people it is shared with.
  lock: `<svg class="icon" viewBox="0 0 16 16" aria-hidden="true"><rect x="3.5" y="7" width="9" height="6.5" rx="1.25"/><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2"/></svg>`,
  cards: `<svg class="icon" viewBox="0 0 16 16" aria-hidden="true"><rect x="2.5" y="2.5" width="4.5" height="4.5" rx="1"/><rect x="9" y="2.5" width="4.5" height="4.5" rx="1"/><rect x="2.5" y="9" width="4.5" height="4.5" rx="1"/><rect x="9" y="9" width="4.5" height="4.5" rx="1"/></svg>`,
  list: `<svg class="icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 4h11M2.5 8h11M2.5 12h11"/></svg>`,
  // Narrowing a listing: three bars, each shorter than the last.
  filter: `<svg class="icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 4h11M4.5 8h7M6.5 12h3"/></svg>`,
  // A property: a tag with its hole.
  tag: `<svg class="icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 2.5h5.25l6 6-5.25 5.25-6-6z"/><circle cx="5.5" cy="5.5" r="1"/></svg>`,
  // Three dots in a row: the actions that do not earn a place of their own in the bar.
  more: `<svg class="icon" viewBox="0 0 16 16" aria-hidden="true"><circle cx="3.5" cy="8" r="1.1" fill="currentColor" stroke="none"/><circle cx="8" cy="8" r="1.1" fill="currentColor" stroke="none"/><circle cx="12.5" cy="8" r="1.1" fill="currentColor" stroke="none"/></svg>`,
  trash: `<svg class="icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 4.5h11M6 4.5v-2h4v2M4 4.5l.75 9h6.5l.75-9M6.5 7v4M9.5 7v4"/></svg>`,
  // Two sliders: the person's own settings.
  settings: `<svg class="icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 5h5.75M11.75 5h1.75M2.5 11h1.75M7.75 11h5.75"/><circle cx="10" cy="5" r="1.75"/><circle cx="6" cy="11" r="1.75"/></svg>`,
  // A shield: the host's Admin section, Usage and People.
  signOut: `<svg class="icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M7 2H2.5v12H7M6 8h8m-3-3 3 3-3 3"/></svg>`,
  admin: `<svg class="icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1.75 13.25 3.75v3.9c0 3-2.15 5.15-5.25 6.6-3.1-1.45-5.25-3.6-5.25-6.6v-3.9z"/></svg>`,
} as const;
