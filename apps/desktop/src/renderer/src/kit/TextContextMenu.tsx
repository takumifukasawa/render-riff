/**
 * TextContextMenu (UI03, decision 0017): the one place that answers `contextmenu` for the whole
 * page. A right-click in a text field, textarea or the code editor opens the kit Menu with Cut /
 * Copy / Paste / Select All; anywhere else nothing opens. The OS menu never shows: the event is
 * always cancelled. A part with its own menu (Hierarchy rows, the Project list) cancels the event
 * itself first and is left alone. Mount once per window.
 */
import { useEffect, useState } from 'react';
import { Menu, type MenuItem } from './Menu';
import {
  isTextSurface,
  textMenuEntries,
  type TextMenuAction,
  type TextMenuEntry,
} from './text-menu-model';

type Open = { x: number; y: number; target: HTMLElement; entries: readonly TextMenuEntry[] };

function selectedTextOf(el: HTMLElement): string {
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    const { selectionStart: a, selectionEnd: b } = el;
    return a === null || b === null ? '' : el.value.slice(Math.min(a, b), Math.max(a, b));
  }
  return window.getSelection()?.toString() ?? '';
}

function textOf(el: HTMLElement): string {
  return el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement
    ? el.value
    : (el.textContent ?? '');
}

function editableOf(el: HTMLElement): boolean {
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)
    return !el.readOnly && !el.disabled;
  return el.isContentEditable;
}

/** Run an action on the surface (the surface is focused first so the command targets it). */
export async function runTextAction(target: HTMLElement, action: TextMenuAction): Promise<void> {
  target.focus({ preventScroll: true });
  if (action === 'selectAll') {
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)
      target.select();
    else document.execCommand('selectAll');
    return;
  }
  if (action === 'paste') {
    // The Electron renderer has no clipboard-read grant (main/midi-permission.ts), so the page's own
    // paste command runs; the clipboard API is the fallback outside Electron.
    if (document.execCommand('paste')) return;
    try {
      const text = await navigator.clipboard.readText();
      if (text) document.execCommand('insertText', false, text);
    } catch {
      /* no clipboard access: nothing to paste */
    }
    return;
  }
  document.execCommand(action);
}

export function TextContextMenu() {
  const [open, setOpen] = useState<Open | null>(null);
  useEffect(() => {
    const on = (e: MouseEvent) => {
      if (e.defaultPrevented) return; // a part with its own menu already handled it
      e.preventDefault(); // never the OS menu
      const t = e.target instanceof HTMLElement ? e.target : null;
      const surface = t && isTextSurface(t) ? t : (t?.closest('[contenteditable="true"]') ?? null);
      if (!(surface instanceof HTMLElement) || !isTextSurface(surface)) {
        setOpen(null);
        return;
      }
      const entries = textMenuEntries({
        editable: editableOf(surface),
        hasSelection: selectedTextOf(surface).length > 0,
        hasText: textOf(surface).length > 0,
      });
      setOpen({ x: e.clientX, y: e.clientY, target: surface, entries });
    };
    document.addEventListener('contextmenu', on);
    return () => document.removeEventListener('contextmenu', on);
  }, []);
  if (!open) return null;
  const mac = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform);
  const items: MenuItem[] = open.entries.map((e) => ({
    id: e.id,
    label: e.label,
    enabled: e.enabled,
    shortcut: `${mac ? 'Cmd' : 'Ctrl'}+${e.key}`,
    testId: `text-menu-${e.id}`,
  }));
  return (
    <Menu
      items={items}
      x={open.x}
      y={open.y}
      aria-label="Text actions"
      testId="text-menu"
      onRun={(id) => {
        const { target } = open;
        setOpen(null);
        void runTextAction(target, id as TextMenuAction);
      }}
      onClose={(refocus) => {
        const { target } = open;
        setOpen(null);
        if (refocus) target.focus({ preventScroll: true });
      }}
    />
  );
}
