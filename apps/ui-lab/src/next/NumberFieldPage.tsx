/** UL1: the NumberField prototype in an Inspector-like panel, in the target look (`.lab-next`). */
import { useState } from 'react';
import { FieldRow, IconButton, Section, Toggle } from '../kit';
import { NumberFieldNext, SnapIcon } from './NumberFieldNext';
import { AXES, posOf, SPECS, START, type SpecKey } from './specs';

type Key = SpecKey;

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
