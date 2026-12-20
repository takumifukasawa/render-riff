/**
 * GL1: the Guidelines page. It shows the real vernia-ui parts, in the theme the Look bar applies,
 * in default / hover / focus / disabled / invalid states, then an Inspector-like column at 320 px
 * and 240 px, then the rule text (docs/design/guidelines/*.md) folded. Lab text here labels the
 * samples; the rules themselves are only read from the md files (rules.ts).
 */
import { useState, type ReactNode } from 'react';
import {
  Checkbox,
  ColorField,
  FramesField,
  Knob,
  NumberField,
  Segmented,
  SnapIcon,
  Switch,
  Timecode,
  ToggleButton,
  type NumberSpec,
  type TimeValue,
} from 'vernia-ui';
import { Button, IconButton, TextField, VectorField } from 'vernia-ui/experimental';
import { FieldRow, Section } from '../kit';
import { Forced } from './Forced';
import { ruleDocs } from './rules';

type Fs = { disabled?: boolean; invalid?: boolean };
type StateName = 'default' | 'hover' | 'focus' | 'disabled' | 'invalid';
const STATES: readonly StateName[] = ['default', 'hover', 'focus', 'disabled', 'invalid'];

/** One part drawn once per state. `render` gets the field state to apply. */
function Part({
  name,
  note,
  states = STATES,
  render,
}: {
  name: string;
  note?: string;
  states?: readonly StateName[];
  render: (fs: Fs) => ReactNode;
}) {
  const draw = (s: StateName): ReactNode => {
    const fs: Fs = { disabled: s === 'disabled', invalid: s === 'invalid' };
    if (s === 'hover') return <Forced state="hover">{render(fs)}</Forced>;
    if (s === 'focus') return <Forced state="focus-visible">{render(fs)}</Forced>;
    return render(fs);
  };
  return (
    <section className="gl-part" aria-label={name} data-part={name}>
      <h3>
        {name}
        {note && <span className="gl-note">{note}</span>}
      </h3>
      <div className="gl-panel">
        {states.map((s) => (
          <div key={s} className="lab-state">
            <span className="lab-state-name">{s}</span>
            <div className="lab-state-body">{draw(s)}</div>
          </div>
        ))}
      </div>
    </section>
  );
}

const PLAIN: NumberSpec = { step: 0.01, snap: 0.5, precision: 2 };
const BAR: NumberSpec = { min: 0, max: 1, step: 0.01, snap: 0.1, precision: 2 };
const BIPOLAR: NumberSpec = { min: -5, max: 5, step: 0.01, snap: 0.5, precision: 2, unit: 'EV' };
const ANGLE: NumberSpec = { step: 1, snap: 15, precision: 0, unit: '°' };

function Num({
  spec,
  label,
  init,
  snap,
  ...fs
}: Fs & { spec: NumberSpec; label: string; init: number; snap?: boolean }) {
  const [v, setV] = useState(init);
  return <NumberField label={label} value={v} spec={spec} snap={snap} onChange={setV} {...fs} />;
}

function Vec({ n, lock, ...fs }: Fs & { n: 2 | 3 | 4; lock?: boolean }) {
  const [v, setV] = useState<number[]>([0, 1.2, -3.5, 1].slice(0, n));
  const [locked, setLocked] = useState(false);
  return (
    <VectorField
      label={`Vector ${n}`}
      value={v}
      spec={PLAIN}
      axes={['X', 'Y', 'Z', 'W'].slice(0, n)}
      onChange={(next) => setV(next)}
      lock={lock ? locked : undefined}
      onLockChange={lock ? setLocked : undefined}
      {...fs}
    />
  );
}

function Color({ picker, ...fs }: Fs & { picker?: boolean }) {
  const [c, setC] = useState('#c85168');
  return <ColorField label="Tint" value={c} onChange={setC} picker={picker} {...fs} />;
}

function Tog({ kind, ...fs }: Fs & { kind: 'switch' | 'checkbox' | 'mixed' | 'button' }) {
  const [on, setOn] = useState(true);
  const p = { label: 'Visible', value: on, onChange: setOn, ...fs };
  if (kind === 'switch') return <Switch {...p} />;
  if (kind === 'checkbox') return <Checkbox {...p} />;
  if (kind === 'mixed') return <Checkbox {...p} mixed />;
  return <ToggleButton {...p}>Mute</ToggleButton>;
}

function Seg(fs: Fs) {
  const [v, setV] = useState('b');
  return (
    <Segmented
      aria-label="Space"
      items={[
        { id: 'a', label: 'Local' },
        { id: 'b', label: 'World' },
        { id: 'c', label: 'Screen' },
      ]}
      value={v}
      onChange={setV}
      {...fs}
    />
  );
}

function Text({ numeric, ...fs }: Fs & { numeric?: boolean }) {
  const [v, setV] = useState(numeric ? '12.5' : 'Main camera');
  return (
    <TextField
      aria-label={numeric ? 'Count' : 'Name'}
      value={v}
      numeric={numeric}
      onChange={(e) => setV(e.target.value)}
      {...fs}
    />
  );
}

function Time({ frames, ...fs }: Fs & { frames?: boolean }) {
  const [t, setT] = useState<TimeValue>({ frames: 1234, fps: 30 });
  return frames ? (
    <FramesField label="Frame" value={t} onChange={setT} {...fs} />
  ) : (
    <Timecode label="Time" value={t} onChange={setT} {...fs} />
  );
}

function Rot({ mode, ...fs }: Fs & { mode: 'ring' | 'plain' }) {
  const [v, setV] = useState(0.4);
  return (
    <Knob label="Mix" value={v} onChange={setV} mode={mode} size="row" readout="beside" {...fs} />
  );
}

const Buttons = ({
  variant,
  ...fs
}: Fs & { variant: 'default' | 'primary' | 'danger' | 'ghost' | 'link' }) => (
  <Button variant={variant} disabled={fs.disabled} aria-invalid={fs.invalid || undefined}>
    {variant}
  </Button>
);

/** An Inspector-like column of labelled rows (kit Section + FieldRow around vernia-ui parts). */
function InspectorColumn({ width }: { width: number }) {
  const [on, setOn] = useState(true);
  const [color, setColor] = useState('#c85168');
  const [pos, setPos] = useState<number[]>([0, 1.2, -3.5]);
  const [rot, setRot] = useState(45);
  const [rough, setRough] = useState(0.4);
  const [name, setName] = useState('Cube');
  return (
    <div className="gl-column" style={{ width }} data-width={width}>
      <Section title="Transform">
        <FieldRow label="Position">
          <VectorField
            label="Position"
            value={pos}
            spec={PLAIN}
            axes={['X', 'Y', 'Z']}
            onChange={setPos}
          />
        </FieldRow>
        <FieldRow label="Rotation">
          <NumberField label="Rotation" value={rot} spec={ANGLE} onChange={setRot} />
        </FieldRow>
        <FieldRow label="Visible">
          <Switch label="Visible" value={on} onChange={setOn} />
        </FieldRow>
      </Section>
      <Section title="Material">
        <FieldRow label="Name">
          <TextField aria-label="Name" value={name} onChange={(e) => setName(e.target.value)} />
        </FieldRow>
        <FieldRow label="Color">
          <ColorField label="Color" value={color} onChange={setColor} />
        </FieldRow>
        <FieldRow label="Roughness">
          <NumberField label="Roughness" value={rough} spec={BAR} onChange={setRough} />
        </FieldRow>
        <FieldRow label="A long label name">
          <NumberField label="A long label name" value={rough} spec={BAR} onChange={setRough} />
        </FieldRow>
      </Section>
    </div>
  );
}

export function GuidelinesPage() {
  const docs = ruleDocs();
  return (
    <div className="gl-page">
      <section aria-labelledby="gl-numbers-h" className="gl-group">
        <h2 id="gl-numbers-h">Numbers and vectors</h2>
        <div className="gl-grid">
          <Part
            name="NumberField"
            render={(fs) => <Num label="Offset" spec={PLAIN} init={1.2} {...fs} />}
          />
          <Part
            name="NumberField (bar)"
            note="range: the bar is the value"
            render={(fs) => <Num label="Roughness" spec={BAR} init={0.4} {...fs} />}
          />
          <Part
            name="NumberField (bar, below 0)"
            states={['default', 'disabled']}
            render={(fs) => <Num label="Exposure" spec={BIPOLAR} init={-0.5} snap {...fs} />}
          />
          <Part name="VectorField 2" render={(fs) => <Vec n={2} {...fs} />} />
          <Part name="VectorField 3" render={(fs) => <Vec n={3} {...fs} />} />
          <Part name="VectorField 4" render={(fs) => <Vec n={4} {...fs} />} />
          <Part name="VectorField 3 + ratio lock" render={(fs) => <Vec n={3} lock {...fs} />} />
          <Part name="Timecode" render={(fs) => <Time {...fs} />} />
          <Part name="FramesField" render={(fs) => <Time frames {...fs} />} />
          <Part name="Knob (ring)" render={(fs) => <Rot mode="ring" {...fs} />} />
          <Part
            name="Knob (plain)"
            states={['default', 'disabled']}
            render={(fs) => <Rot mode="plain" {...fs} />}
          />
        </div>
      </section>
      <section aria-labelledby="gl-color-h" className="gl-group">
        <h2 id="gl-color-h">Colour, toggles, choices, text</h2>
        <div className="gl-grid">
          <Part name="ColorField (picker)" render={(fs) => <Color {...fs} />} />
          <Part
            name="ColorField (hex only)"
            states={['default', 'disabled']}
            render={(fs) => <Color picker={false} {...fs} />}
          />
          <Part name="Switch" render={(fs) => <Tog kind="switch" {...fs} />} />
          <Part name="Checkbox" render={(fs) => <Tog kind="checkbox" {...fs} />} />
          <Part
            name="Checkbox (mixed)"
            states={['default', 'disabled']}
            render={(fs) => <Tog kind="mixed" {...fs} />}
          />
          <Part
            name="ToggleButton"
            states={['default', 'disabled']}
            render={(fs) => <Tog kind="button" {...fs} />}
          />
          <Part name="Segmented" render={(fs) => <Seg {...fs} />} />
          <Part name="TextField" render={(fs) => <Text {...fs} />} />
          <Part
            name="TextField (numeric)"
            states={['default', 'disabled', 'invalid']}
            render={(fs) => <Text numeric {...fs} />}
          />
        </div>
      </section>
      <section aria-labelledby="gl-buttons-h" className="gl-group">
        <h2 id="gl-buttons-h">Buttons</h2>
        <div className="gl-grid">
          <Part
            name="Button tones"
            states={['default', 'hover', 'focus', 'disabled']}
            render={(fs) => (
              <>
                {(['default', 'primary', 'danger', 'ghost', 'link'] as const).map((v) => (
                  <Buttons key={v} variant={v} {...fs} />
                ))}
              </>
            )}
          />
          <Part
            name="Button (pressed)"
            states={['default', 'disabled']}
            render={(fs) => (
              <>
                <Button aria-pressed="true" disabled={fs.disabled}>
                  Pressed
                </Button>
                <Button aria-pressed="false" disabled={fs.disabled}>
                  Not pressed
                </Button>
              </>
            )}
          />
          <Part
            name="IconButton"
            states={['default', 'hover', 'focus', 'disabled']}
            render={(fs) => (
              <IconButton label="Snap" disabled={fs.disabled}>
                <SnapIcon />
              </IconButton>
            )}
          />
        </div>
      </section>
      <section aria-labelledby="gl-insp-h" className="gl-group">
        <h2 id="gl-insp-h">Inspector column</h2>
        <div className="gl-columns">
          <InspectorColumn width={320} />
          <InspectorColumn width={240} />
        </div>
      </section>
      <section aria-labelledby="gl-rules-h" className="gl-group">
        <h2 id="gl-rules-h">Rules</h2>
        <div className="gl-rules">
          {docs.map((d) => (
            <details key={d.file} data-rule={d.file}>
              <summary>
                {d.title} <span className="gl-note">{d.file}</span>
              </summary>
              <pre>{d.text}</pre>
            </details>
          ))}
        </div>
      </section>
    </div>
  );
}
