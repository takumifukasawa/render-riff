/**
 * UL1b: the NumberField and Slider rows of the next column, drawn with NumberFieldNext (the target
 * design replaces both: a ranged value is the bar inside the field). Hover / drag / typing are by
 * pointer (the prototype has no forced states).
 */
import { useState } from 'react';
import { NumberFieldNext } from '../next/NumberFieldNext';
import { AXES, posOf, SPECS, START, type SpecKey } from '../next/specs';
import { St } from './St';

function useVals() {
  const [vals, setVals] = useState(START);
  const set = (k: SpecKey) => (v: number) => setVals((o) => ({ ...o, [k]: v }));
  return { vals, set };
}

export function NumberDemoNext() {
  const { vals, set } = useVals();
  const one = (label: string, k: SpecKey, o: { disabled?: boolean; invalid?: boolean } = {}) => (
    <NumberFieldNext
      label={label}
      value={vals[k]}
      spec={SPECS[k]}
      disabled={o.disabled}
      invalid={o.invalid}
      onChange={set(k)}
    />
  );
  const keys = ['px', 'py', 'pz'] as const;
  return (
    <>
      <St s="normal">{one('Scale', 'scale')}</St>
      <St s="unit">{one('Rotation', 'ry')}</St>
      <St s="vector">
        <div className="lnf-vector">
          {keys.map((k, i) => (
            <NumberFieldNext
              key={k}
              label="Position"
              axis={AXES[i]}
              position={posOf(i, keys.length)}
              value={vals[k]}
              spec={SPECS[k]}
              onChange={set(k)}
            />
          ))}
        </div>
      </St>
      <St s="disabled">{one('Scale', 'scale', { disabled: true })}</St>
      <St s="invalid">{one('Scale', 'scale', { invalid: true })}</St>
    </>
  );
}

export function SliderDemoNext() {
  const { vals, set } = useVals();
  const one = (
    label: string,
    k: SpecKey,
    o: { snap?: boolean; disabled?: boolean; invalid?: boolean } = {},
  ) => (
    <NumberFieldNext
      label={label}
      value={vals[k]}
      spec={SPECS[k]}
      snap={o.snap}
      disabled={o.disabled}
      invalid={o.invalid}
      onChange={set(k)}
    />
  );
  return (
    <>
      <St s="normal">{one('Roughness', 'rough')}</St>
      <St s="below 0">{one('Exposure', 'exposure')}</St>
      <St s="snap on">{one('Metalness', 'metal', { snap: true })}</St>
      <St s="disabled">{one('Roughness', 'rough', { disabled: true })}</St>
      <St s="invalid">{one('Roughness', 'rough', { invalid: true })}</St>
    </>
  );
}
