/**
 * The in-app folder browser's model (UI04, decision 0017): which folder entry is selected after a
 * key, what Enter / Backspace / the arrows do, the path text. Plain functions, no React
 * (FolderPicker.tsx draws it); main lists the folders (main/folder-browse.ts).
 */
import { menuFocusIndex, typeAheadStep, type TypeAhead } from '../kit/menu-model';

/** What a key in the folder list asks the picker to do. */
export type ListAction =
  | { type: 'select'; index: number; typeAhead?: TypeAhead }
  | { type: 'open'; index: number }
  | { type: 'up' }
  | { type: 'none' };

/**
 * Keyboard in the folder list: Up / Down / Home / End move the selection, Enter / Right / Space...
 * (Enter and Right) go into the selected folder, Backspace / Left / Alt+Up go to the parent
 * folder, a printable key jumps to the next folder starting with it (type-ahead).
 */
export function folderListKey(
  names: readonly string[],
  selected: number | null,
  e: { key: string; altKey?: boolean; ctrlKey?: boolean; metaKey?: boolean },
  typing: TypeAhead,
  now: number,
): ListAction {
  const enabled = names.map(() => true);
  const from = selected ?? -1;
  if (e.key === 'ArrowUp' && e.altKey) return { type: 'up' };
  if (e.key === 'Backspace' || e.key === 'ArrowLeft') return { type: 'up' };
  if ((e.key === 'Enter' || e.key === 'ArrowRight') && selected !== null)
    return { type: 'open', index: selected };
  const move = menuFocusIndex(enabled, from, e.key);
  if (move !== null) return { type: 'select', index: move };
  if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && e.key !== ' ') {
    const t = typeAheadStep(typing, e.key, now, names, enabled, from);
    if (t.index !== null) return { type: 'select', index: t.index, typeAhead: t.state };
  }
  return { type: 'none' };
}

/** Path separator of a folder path (a Windows path has a drive or backslashes). */
export function separatorOf(path: string): '/' | '\\' {
  return /^[A-Za-z]:|\\/.test(path) && !path.includes('/') ? '\\' : '/';
}

/** `dir` + `name` with the path's own separator (no duplicate at a root). */
export function joinFolder(dir: string, name: string): string {
  const sep = separatorOf(dir);
  return dir.endsWith(sep) ? `${dir}${name}` : `${dir}${sep}${name}`;
}

/** Last segment of a folder path (the folder's own name; the whole path at a root). */
export function folderLabel(path: string): string {
  const sep = separatorOf(path);
  const parts = path.split(sep).filter((s) => s !== '');
  return parts.length === 0 ? path : parts[parts.length - 1]!;
}

/** Whether a typed path can be sent to main (absolute: `/x`, `C:\x`, `\\server\x`). */
export function looksAbsolute(path: string): boolean {
  return path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(path) || path.startsWith('\\\\');
}

/** The text in the path field after the user typed `text`: surrounding spaces / quotes dropped. */
export function cleanTypedPath(text: string): string {
  return text.trim().replace(/^(["'])(.*)\1$/, '$2');
}

/** "N folders" / "1 folder" / "No folders" under the list. */
export function folderCountText(n: number, truncated: 'entries' | 'time' | null): string {
  const base = n === 0 ? 'No folders' : n === 1 ? '1 folder' : `${n} folders`;
  if (truncated === 'entries') return `${base} shown (the folder is too large to list completely)`;
  if (truncated === 'time') return `${base} shown (the folder is slow to read: the list is cut)`;
  return base;
}
