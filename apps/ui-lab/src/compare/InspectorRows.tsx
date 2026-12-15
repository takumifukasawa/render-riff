/**
 * UL1: a few Inspector-like rows (Transform, Material). The current column is built from kit parts
 * only; the next column (UL1b) uses NumberFieldNext for every number, as the target design does,
 * with the magnet button of the prototype for snap.
 */
import { Fragment, useState } from 'react';
import {
  ColorField,
  FieldRow,
  IconButton,
  NumberField,
  Section,
  Select,
  Slider,
  Toggle,
  type SelectOption,
} from '../kit';
import { ColorFieldNext } from '../next/ColorFieldNext';
import { NumberFieldNext, SnapIcon } from '../next/NumberFieldNext';
import { AXES, posOf, SPECS, START, type SpecKey } from '../next/specs';

const noop = () => {};
const BLEND: SelectOption[] = [
  { value: 'normal', label: 'Normal' },
  { value: 'add', label: 'Add' },
  { value: 'multiply', label: 'Multiply' },
];

/** The rows that are the same in both columns (colour, blend, shadow). */
function useShared(next = false) {
  const [color, setColor] = useState('#c85168');
  const [blend, setBlend] = useState('normal');
  const [shadow, setShadow] = useState(true);
  return {
    color: (
      <FieldRow label="Color">
        {next ? (
          <ColorFieldNext label="Color" value={color} onChange={setColor} />
        ) : (
          <ColorField label="Color" value={color} onChange={setColor} />
        )}
      </FieldRow>
    ),
    rest: (
      <>
        <FieldRow label="Blend">
          {(ids) => (
            <Select
              aria-labelledby={ids.labelId}
              options={BLEND}
              value={blend}
              onChange={setBlend}
            />
          )}
        </FieldRow>
        <FieldRow label="Cast shadow">
          <Toggle checked={shadow} onChange={setShadow} aria-label="Cast shadow" />
        </FieldRow>
      </>
    ),
  };
}

export function InspectorRows({ next = false }: { next?: boolean }) {
  return next ? <RowsNext /> : <RowsCurrent />;
}

function RowsCurrent() {
  const [pos, setPos] = useState([0, 1.2, -3.5]);
  const [rot, setRot] = useState([0, 45, 0]);
  const [scale, setScale] = useState(1);
  const [rough, setRough] = useState(0.4);
  const [metal, setMetal] = useState(0.1);
  const [exposure, setExposure] = useState(-0.5);
  const shared = useShared();

  const num = (label: string, v: number, set: (v: number) => void, step = 0.01, precision = 2) => (
    <NumberField
      label={label}
      testId={`lab-${label}`}
      value={v}
      step={step}
      precision={precision}
      onDragStart={noop}
      onDragEnd={noop}
      onDragCancel={noop}
      onDrag={set}
      onSubmit={set}
    />
  );
  const vec = (
    label: string,
    vs: number[],
    set: (v: number[]) => void,
    step?: number,
    prec?: number,
  ) =>
    vs.map((v, i) => (
      <Fragment key={i}>
        {num(
          `${label} ${'xyz'[i]}`,
          v,
          (n) => set(vs.map((o, j) => (j === i ? n : o))),
          step,
          prec,
        )}
      </Fragment>
    ));
  const slider = (label: string, v: number, set: (v: number) => void) => (
    <FieldRow label={label}>
      <Slider label={label} min={0} max={1} step={0.01} value={v} onChange={set} />
    </FieldRow>
  );

  return (
    <div className="lab-fill">
      <Section title="Transform">
        <FieldRow label="Position">{vec('Position', pos, setPos)}</FieldRow>
        <FieldRow label="Rotation">{vec('Rotation', rot, setRot, 1, 0)}</FieldRow>
        <FieldRow label="Scale">{num('Scale', scale, setScale)}</FieldRow>
      </Section>
      <Section title="Material">
        {shared.color}
        {slider('Roughness', rough, setRough)}
        {slider('Metalness', metal, setMetal)}
        <FieldRow label="Exposure">{num('Exposure', exposure, setExposure)}</FieldRow>
        {shared.rest}
      </Section>
    </div>
  );
}

function RowsNext() {
  const [vals, setVals] = useState(START);
  const [snap, setSnap] = useState(false);
  const shared = useShared(true);
  const set = (k: SpecKey) => (v: number) => setVals((o) => ({ ...o, [k]: v }));

  const num = (label: string, k: SpecKey) => (
    <FieldRow label={label}>
      <NumberFieldNext
        label={label}
        value={vals[k]}
        spec={SPECS[k]}
        snap={snap}
        onChange={set(k)}
      />
    </FieldRow>
  );
  const vec = (label: string, keys: readonly SpecKey[]) => (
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
    <div className="lab-fill">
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
        {shared.color}
        {num('Roughness', 'rough')}
        {num('Metalness', 'metal')}
        {num('Exposure', 'exposure')}
        {shared.rest}
      </Section>
    </div>
  );
}
