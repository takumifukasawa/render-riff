/** Cmd/Ctrl+Shift+F cycles to the next editable function (Alt added: the previous one). */
interface KeyLike {
  code?: string;
  key: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
}

/** 1 = next, -1 = previous, 0 = not the function-cycle shortcut. */
export function functionCycleStep(e: KeyLike): 1 | -1 | 0 {
  if (!(e.metaKey || e.ctrlKey) || !e.shiftKey) return 0;
  if (e.code !== 'KeyF' && e.key.toLowerCase() !== 'f') return 0;
  return e.altKey ? -1 : 1;
}
