/**
 * The text context menu (UI03, decision 0017: no native context menu anywhere): which element is
 * an editing surface, and which of Cut / Copy / Paste / Select All the menu offers. Plain
 * functions, no React.
 */

export type TextMenuAction = 'cut' | 'copy' | 'paste' | 'selectAll';

export type TextMenuState = {
  editable: boolean;
  hasSelection: boolean;
  hasText: boolean;
};

export type TextMenuEntry = {
  id: TextMenuAction;
  label: string;
  enabled: boolean;
  /** The chord without its modifier ("X"); the view prefixes Cmd / Ctrl. */
  key: string;
};

/** Input types that hold typed text (a button / checkbox input is not an editing surface). */
const TEXT_INPUT_TYPES = new Set(['text', 'search', 'url', 'tel', 'email', 'password', '']);

type ElLike = {
  tagName?: string;
  type?: string;
  isContentEditable?: boolean;
  closest?: (sel: string) => ElLike | null;
};

/** True for an input / textarea / contenteditable (a code editor's content) that takes typed text. */
export function isTextSurface(el: ElLike | null | undefined): boolean {
  if (!el) return false;
  const tag = el.tagName?.toUpperCase();
  if (tag === 'TEXTAREA') return true;
  if (tag === 'INPUT') return TEXT_INPUT_TYPES.has((el.type ?? '').toLowerCase());
  return el.isContentEditable === true;
}

/** The items for a surface: Cut needs an editable selection, Copy a selection, Paste an editable one. */
export function textMenuEntries(s: TextMenuState): readonly TextMenuEntry[] {
  return [
    { id: 'cut', label: 'Cut', enabled: s.editable && s.hasSelection, key: 'X' },
    { id: 'copy', label: 'Copy', enabled: s.hasSelection, key: 'C' },
    { id: 'paste', label: 'Paste', enabled: s.editable, key: 'V' },
    { id: 'selectAll', label: 'Select All', enabled: s.hasText, key: 'A' },
  ];
}
