/**
 * Inspector "Editor look" section (U03; decision 0013: "Presets" renamed "Editor look"): the
 * editor look presets (also Cmd/Ctrl+1..9, command `look.preset`) and the code layout over the
 * image (overlay / split, Cmd/Ctrl+Shift+L, command `layout.toggle`). The state lives in App
 * (look/useLook.ts, which owns the commands); this only shows it.
 */
import type { LayoutMode } from '../layout/shortcuts';
import { PRESETS } from '../look/presets';
import { Segmented } from './controls';

export type LookProps = {
  presetId: string;
  onPreset: (id: string) => void;
  mode: LayoutMode;
  onToggleLayout: () => void;
};

export function LookPresetControl({ presetId, onPreset }: LookProps) {
  return (
    <Segmented
      options={PRESETS.map((p) => p.id)}
      value={presetId}
      onPick={onPreset}
      label={(id) => PRESETS.find((p) => p.id === id)?.name ?? id}
      title={(id) => {
        const i = PRESETS.findIndex((p) => p.id === id);
        return i >= 0 && i < 9 ? `Editor look (Cmd/Ctrl+${i + 1})` : 'Editor look';
      }}
      testId={(id) => `look-preset-${id}`}
    />
  );
}

const MODES: readonly LayoutMode[] = ['overlay', 'split'];

export function LookLayoutControl({ mode, onToggleLayout }: LookProps) {
  return (
    <Segmented
      options={MODES}
      value={mode}
      onPick={(m) => {
        if (m !== mode) onToggleLayout();
      }}
      title={(m) =>
        `Code ${m === 'overlay' ? 'over the image' : 'beside the image'} (Cmd/Ctrl+Shift+L)`
      }
      testId={(m) => `look-layout-${m}`}
    />
  );
}
