import { useCallback, useEffect, useState } from 'react';
import {
  isLayoutToggle,
  nextLayout,
  presetIndexFromEvent,
  type LayoutMode,
} from '../layout/shortcuts';
import { PRESETS, applyPreset, loadPresetId, savePresetId } from './presets';

function apply(id: string): boolean {
  const p = PRESETS.find((x) => x.id === id);
  if (!p) return false;
  applyPreset(document.documentElement, p);
  return true;
}

/** Layout mode + live preset state, with global shortcuts (capture phase, before CodeMirror). */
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

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isLayoutToggle(e)) {
        e.preventDefault();
        e.stopPropagation();
        setMode(nextLayout);
        return;
      }
      const i = presetIndexFromEvent(e);
      const p = i === null ? undefined : PRESETS[i];
      if (p) {
        e.preventDefault();
        e.stopPropagation();
        choose(p.id);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [choose]);

  const toggleLayout = useCallback(() => setMode(nextLayout), []);
  return { mode, presetId, choose, toggleLayout };
}
