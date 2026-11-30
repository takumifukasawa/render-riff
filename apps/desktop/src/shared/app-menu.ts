/**
 * The application menu as data for the designed in-window menu (UI04, decision 0017): Windows and
 * Linux draw File / Edit / View / Window in the title bar from the same menu main installs
 * (main/menu.ts), so the entries and accelerators cannot drift. macOS keeps the OS menu bar. Plain
 * data + functions.
 */

export type AppMenuEntry =
  | { kind: 'separator' }
  | {
      kind: 'item';
      label: string;
      enabled: boolean;
      /** Display text of the accelerator ("Ctrl+Shift+N"), if any. */
      shortcut?: string;
      /** Sub-menu entries (an item with them is not run, it opens them). */
      submenu?: AppMenuEntry[];
    };

/** The menu bar: top-level menus, each with entries. */
export type AppMenuModel = { label: string; entries: AppMenuEntry[] }[];

/** Deepest sub-menu level the page may ask main to run (the menu has 3). */
export const MAX_MENU_DEPTH = 5;

/** `CmdOrCtrl+Shift+N` -> "Ctrl+Shift+N" (Windows / Linux) or "Cmd+Shift+N" (macOS). */
export function displayAccelerator(accelerator: string, platform: string): string {
  const mac = platform === 'darwin';
  return accelerator
    .split('+')
    .map((k) => {
      if (k === 'CmdOrCtrl' || k === 'CommandOrControl') return mac ? 'Cmd' : 'Ctrl';
      if (k === 'Command') return 'Cmd';
      if (k === 'Control') return 'Ctrl';
      if (k === 'Plus') return '+';
      return k;
    })
    .join('+');
}

/** A path into the model: top-level menu index, then entry indices (a page-sent value is checked). */
export function isMenuPath(v: unknown): v is number[] {
  return (
    Array.isArray(v) &&
    v.length >= 2 &&
    v.length <= MAX_MENU_DEPTH &&
    v.every((n) => Number.isInteger(n) && (n as number) >= 0 && (n as number) < 1000)
  );
}

/** The entries shown when the user has drilled into `trail` (indices into nested submenus). */
export function entriesAt(entries: AppMenuEntry[], trail: readonly number[]): AppMenuEntry[] {
  let cur = entries;
  for (const i of trail) {
    const e = cur[i];
    if (!e || e.kind !== 'item' || !e.submenu) return cur;
    cur = e.submenu;
  }
  return cur;
}
