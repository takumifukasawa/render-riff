/** UL1: the NumberField prototype in an Inspector-like panel, in the target look (`.lab-next`). */
import { useState } from 'react';
import { FieldRow, IconButton, Section, Toggle } from '../kit';
import { NumberFieldNext, SnapIcon, type FieldPosition } from './NumberFieldNext';
import type { NumberSpec } from './number-field-next-model';

const SPECS = {
  px: { step: 0.01, snap: 0.5, precision: 2 },
  py: { step: 0.01, snap: 0.5, precision: 2 },
  pz: { step: 0.01, snap: 0.5, precision: 2 },
  rx: { step: 1, snap: 15, precision: 0, unit: '°' },
  ry: { step: 1, snap: 15, precision: 0, unit: '°' },
  rz: { step: 1, snap: 15, precision: 0, unit: '°' },
  scale: { min: 0, step: 0.01, snap: 0.25, precision: 2, unit: '×' },
  rough: { min: 0, max: 1, step: 0.01, snap: 0.1, precision: 2 },
  metal: { min: 0, max: 1, step: 0.01, snap: 0.1, precision: 2 },
  exposure: { min: -5, max: 5, step: 0.01, snap: 0.5, precision: 2, unit: 'EV' },
  speed: { min: 0, max: 4, step: 0.01, snap: 0.25, precision: 2, unit: '×' },
  offset: { step: 0.01, snap: 0.5, precision: 2, unit: 's' },
} satisfies Record<string, NumberSpec>;

type Key = keyof typeof SPECS;

const START: Record<Key, number> = {
  px: 0,
  py: 1.2,
  pz: -3.5,
  rx: 0,
  ry: 45,
  rz: 0,
  scale: 1,
  rough: 0.4,
  metal: 0.1,
  exposure: -0.5,
  speed: 1,
  offset: 0,
};

const AXES = ['X', 'Y', 'Z'] as const;
const posOf = (i: number, n: number): FieldPosition =>
  n === 1 ? 'single' : i === 0 ? 'start' : i === n - 1 ? 'end' : 'mid';

export function NumberFieldPage() {
  const [vals, setVals] = useState(START);
  const [snap, setSnap] = useState(false);
  const [shadow, setShadow] = useState(true);
  const [loop, setLoop] = useState(false);
  const set = (k: Key) => (v: number) => setVals((o) => ({ ...o, [k]: v }));

  const num = (label: string, k: Key, disabled?: boolean) => (
    <FieldRow label={label}>
      <NumberFieldNext
        label={label}
        value={vals[k]}
        spec={SPECS[k]}
        snap={snap}
        disabled={disabled}
        onChange={set(k)}
      />
    </FieldRow>
  );
  const vec = (label: string, keys: readonly Key[]) => (
    <FieldRow label={label}>
      <div className="lnf-vector">
        {keys.map((k, i) => (
          <NumberFieldNext
            key={k}
            label={label}
            axis={AXES[i]}
            position={posOf(i, keys.length)}
            value={vals[k]}
            spec={SPECS[k]}
            snap={snap}
            onChange={set(k)}
          />
        ))}
      </div>
    </FieldRow>
  );

  return (
    <div className="lab-next lab-panel lab-proto" data-testid="lab-number-proto">
      <div className="lab-panel-tools">
        <IconButton label="Snap" aria-pressed={snap} onClick={() => setSnap((s) => !s)}>
          <SnapIcon />
        </IconButton>
      </div>
      <Section title="Transform">
        {vec('Position', ['px', 'py', 'pz'])}
        {vec('Rotation', ['rx', 'ry', 'rz'])}
        {num('Scale', 'scale')}
      </Section>
      <Section title="Material">
        {num('Roughness', 'rough')}
        {num('Metalness', 'metal')}
        {num('Exposure', 'exposure')}
        <FieldRow label="Cast shadow">
          <Toggle checked={shadow} onChange={setShadow} aria-label="Cast shadow" />
        </FieldRow>
      </Section>
      <Section title="Animation">
        {num('Speed', 'speed')}
        {num('Offset', 'offset')}
        {num('Read-only', 'metal', true)}
        <FieldRow label="Loop">
          <Toggle checked={loop} onChange={setLoop} aria-label="Loop" />
        </FieldRow>
      </Section>
    </div>
  );
}
