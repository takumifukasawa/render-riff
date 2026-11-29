import { useCallback, useEffect, useState } from 'react';
import { useCommand } from '../commands/window-commands';
import { nextLayout, type LayoutMode } from '../layout/shortcuts';
import { PRESETS, applyPreset, loadPresetId, savePresetId } from './presets';

function apply(id: string): boolean {
  const p = PRESETS.find((x) => x.id === id);
  if (!p) return false;
  applyPreset(document.documentElement, p);
  return true;
}

/** `{ index }` (the keys Cmd/Ctrl+1..9, the deck) or `{ id }` (the inspector picker, V02). */
const presetAt = (args: unknown) => {
  const a = args as { index?: unknown; id?: unknown } | undefined;
  if (typeof a?.index === 'number') return PRESETS[a.index];
  return typeof a?.id === 'string' ? PRESETS.find((p) => p.id === a.id) : undefined;
};

/**
 * Layout mode + live preset state, with their commands `layout.toggle` and `look.preset`
 * (`{ index }`; keys Cmd/Ctrl+Shift+L and Cmd/Ctrl+1..9 in commands/keymap.ts).
 */
export function useLook() {
  const [mode, setMode] = useState<LayoutMode>('overlay');
  const [presetId, setPresetId] = useState(loadPresetId);

  const choose = useCallback((id: string) => {
    if (!apply(id)) return;
    savePresetId(id);
    setPresetId(id);
  }, []);

  // Apply the persisted preset once at mount.
  useEffect(() => {
    apply(loadPresetId());
  }, []);

  const toggleLayout = useCallback(() => setMode(nextLayout), []);
  useCommand('layout.toggle', 'Toggle layout (overlay / split)', toggleLayout);
  useCommand(
    'look.preset',
    'Editor look',
    (args) => {
      const p = presetAt(args);
      if (p) choose(p.id);
    },
    (args) => presetAt(args) !== undefined,
    // K401: `look.preset <id>` in the command palette
    { arg: { values: PRESETS.map((p) => p.id), toArgs: (id) => ({ id }), required: true } },
  );
  return { mode, presetId, choose, toggleLayout };
}
