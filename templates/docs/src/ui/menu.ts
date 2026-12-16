// What the slash menu and the `@` menu share: the list they draw at the caret (BlockMenu.tsx).

/** What the menu lists: the slash menu's blocks, or the `@` menu's people, tabs and chips. */
export type Choice = { label: string; icon: string; detail?: string };

/** What the page draws while the menu is open; null while it is closed. */
export type MenuState = {
  entries: readonly Choice[];
  selected: number;
  /** The list's accessible name. */
  label?: string;
  /** A sentence under the list, such as why it holds nothing. */
  note?: string | undefined;
  left: number;
  top: number;
  bottom: number;
  choose(index: number): void;
};

export const menuId = "block-menu";
