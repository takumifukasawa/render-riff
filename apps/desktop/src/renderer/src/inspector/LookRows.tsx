/**
 * Inspector "Editor look" section (U03, UI06; decision 0017 addendum "the code overlay look"):
 * the look of the code over the image is the PROJECT's (project.json `settings.look`, Dense by
 * default): each value has its own row, "Start from" copies a built-in preset's values into it
 * (asked first: it replaces the edits), and the preset buttons (also Cmd/Ctrl+1..9, command
 * `look.preset`) are show cues for this session only. The code layout over the image (overlay /
 * split, Cmd/Ctrl+Shift+L, command `layout.toggle`) is unchanged. The state lives in App
 * (look/useLook.ts, which owns the commands and the saving); this only shows it.
 */
import { useState } from 'react';
import { ColorField, Button, Notice, Select, Slider } from '../kit';
import type { LayoutMode } from '../layout/shortcuts';
import {
  LOOK_RANGES,
  TEXT_SHADOWS,
  looksEqual,
  type Look,
  type TextShadow,
} from '../../../shared/project-look';
import { PRESETS, START_PRESETS } from '../look/presets';
import { PROJECT_LOOK } from '../look/useLook';
import { Note, Segmented } from './controls';

export type LookProps = {
  /** The show cue (a preset id) or `project` (no cue). */
  presetId: string;
  onPreset: (id: string) => void;
  mode: LayoutMode;
  onToggleLayout: () => void;
  /** The project's look and how to change it (saved to project.json by the owner). */
  look: Look;
  onEdit: (patch: Partial<Look>) => void;
  onStartFrom: (id: string) => void;
  /** Why the last save failed, if it did. */
  saveProblem: string | null;
};

/** The show cue: Project (none) or a preset, this session only. */
export function LookPresetControl({ presetId, onPreset }: LookProps) {
  return (
    <Segmented
      options={[PROJECT_LOOK, ...PRESETS.map((p) => p.id)]}
      value={presetId}
      onPick={onPreset}
      label={(id) =>
        id === PROJECT_LOOK ? 'Project' : (PRESETS.find((p) => p.id === id)?.name ?? id)
      }
      title={(id) => {
        if (id === PROJECT_LOOK) return "The project's own look (nothing is shown on top of it)";
        const i = PRESETS.findIndex((p) => p.id === id);
        return i >= 0 && i < 9
          ? `Show this look for now, not saved (Cmd/Ctrl+${i + 1})`
          : 'Show this look for now, not saved';
      }}
      testId={(id) => `look-preset-${id}`}
    />
  );
}

/** "Start from": copy a preset's values into the project's look, after a question. */
export function LookStartControl(p: LookProps) {
  const [ask, setAsk] = useState<string | null>(null);
  const pick = (id: string) => {
    const preset = PRESETS.find((x) => x.id === id);
    if (!preset) return;
    if (looksEqual(preset.look, p.look)) return setAsk(null); // nothing would change
    setAsk(id);
  };
  const name = PRESETS.find((x) => x.id === ask)?.name ?? '';
  return (
    <div className="rr-stack">
      <div className="rr-row">
        {START_PRESETS.map((s) => (
          <Button key={s.id} data-testid={`look-start-${s.id}`} onClick={() => pick(s.id)}>
            {s.name}
          </Button>
        ))}
      </div>
      {ask && (
        <Notice
          tone="ask"
          label="Confirm"
          slot="look-start-notice"
          focusKey={ask}
          message={`Replace this project's look with ${name}? Your edits to the look are overwritten.`}
          actions={[
            {
              label: 'Replace',
              testId: 'look-start-confirm',
              onClick: () => {
                p.onStartFrom(ask);
                setAsk(null);
              },
            },
            { label: 'Cancel', testId: 'look-start-cancel', onClick: () => setAsk(null) },
          ]}
          onEscape={() => setAsk(null)}
        />
      )}
      {p.saveProblem && (
        <Note tone="error" testId="look-save-problem">
          project.json was not saved: {p.saveProblem}
        </Note>
      )}
    </div>
  );
}

const SHADOW_LABEL: Record<TextShadow, string> = {
  none: 'None',
  dark: 'Dark outline',
  glow: 'Glow',
};

type NumKey = keyof typeof LOOK_RANGES;

function NumberLook(p: LookProps & { k: NumKey; label: string; unit?: string }) {
  const r = LOOK_RANGES[p.k];
  return (
    <Slider
      testId={`look-${p.k}`}
      label={p.label}
      min={r.min}
      max={r.max}
      step={r.step}
      value={p.look[p.k]}
      valueText={(v) => `${v}${p.unit ?? ''}`}
      onChange={(v) => p.onEdit({ [p.k]: v })}
    />
  );
}

export const LookFgControl = (p: LookProps) => (
  <ColorField
    label="Text colour"
    testId="look-fg"
    value={p.look.fg}
    onChange={(fg) => p.onEdit({ fg })}
  />
);
export const LookFontSizeControl = (p: LookProps) => (
  <NumberLook {...p} k="fontSize" label="Font size" unit=" px" />
);
export const LookLineHeightControl = (p: LookProps) => (
  <NumberLook {...p} k="lineHeight" label="Line height" />
);
export const LookLineBgControl = (p: LookProps) => (
  <ColorField
    label="Line background colour"
    testId="look-line-bg"
    value={p.look.lineBg}
    onChange={(lineBg) => p.onEdit({ lineBg })}
  />
);
export const LookLineBgAlphaControl = (p: LookProps) => (
  <NumberLook {...p} k="lineBgAlpha" label="Line background opacity" />
);
export const LookShadowControl = (p: LookProps) => (
  <Select
    aria-label="Text shadow"
    testId="look-text-shadow"
    value={p.look.textShadow}
    options={TEXT_SHADOWS.map((v) => ({ value: v, label: SHADOW_LABEL[v] }))}
    onChange={(v) => p.onEdit({ textShadow: v as TextShadow })}
  />
);
export const LookOpacityControl = (p: LookProps) => (
  <NumberLook {...p} k="opacity" label="Code opacity" />
);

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
