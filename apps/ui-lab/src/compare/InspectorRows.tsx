/** UL1: a few Inspector-like rows (Transform, Material) built from kit parts only. */
import { Fragment, useState } from 'react';
import {
  ColorField,
  FieldRow,
  NumberField,
  Section,
  Select,
  Slider,
  Toggle,
  type SelectOption,
} from '../kit';

const noop = () => {};
const BLEND: SelectOption[] = [
  { value: 'normal', label: 'Normal' },
  { value: 'add', label: 'Add' },
  { value: 'multiply', label: 'Multiply' },
];

export function InspectorRows() {
  const [pos, setPos] = useState([0, 1.2, -3.5]);
  const [rot, setRot] = useState([0, 45, 0]);
  const [scale, setScale] = useState(1);
  const [color, setColor] = useState('#c85168');
  const [rough, setRough] = useState(0.4);
  const [blend, setBlend] = useState('normal');
  const [shadow, setShadow] = useState(true);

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

  return (
    <div className="lab-fill">
      <Section title="Transform">
        <FieldRow label="Position">{vec('Position', pos, setPos)}</FieldRow>
        <FieldRow label="Rotation">{vec('Rotation', rot, setRot, 1, 0)}</FieldRow>
        <FieldRow label="Scale">{num('Scale', scale, setScale)}</FieldRow>
      </Section>
      <Section title="Material">
        <FieldRow label="Color">
          <ColorField label="Color" value={color} onChange={setColor} />
        </FieldRow>
        <FieldRow label="Roughness">
          <Slider label="Roughness" min={0} max={1} step={0.01} value={rough} onChange={setRough} />
        </FieldRow>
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
      </Section>
    </div>
  );
}
