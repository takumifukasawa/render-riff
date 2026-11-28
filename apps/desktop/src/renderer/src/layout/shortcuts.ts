// The layout mode. Its key (Cmd/Ctrl+Shift+L, command `layout.toggle`) lives in commands/keymap.ts.
export type LayoutMode = 'overlay' | 'split';

export function nextLayout(m: LayoutMode): LayoutMode {
  return m === 'overlay' ? 'split' : 'overlay';
}
