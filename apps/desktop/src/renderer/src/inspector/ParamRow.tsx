/**
 * One inspector row generated from a param declaration (U03): bool = toggle, enum = one button per
 * option, float / int = slider + readout, color / vec = one slider per component. Every change is
 * `param.set` (the same message MIDI and the keys use); the shown value follows the 4 Hz
 * `hud.tick` except while a slider is dragged, and briefly after a key / release / toggle until the HUD
 * reports the sent value (`held-value.ts`): a focused slider still shows MIDI / external changes. Test ids: `param-<id with . -> ->` (+ `-<option>`
 * for an enum, `-r|g|b` / `-x|y|z` for a component).
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ParamValue } from '@render-riff/params';
import { getEngineClient } from '../host/engine-client';
import { Slider } from '../kit';
import { Row, Segmented, Toggle } from './controls';
import { markerFieldOfParam } from './key-marker-rows';
import { EmptyKeySlot, RowKeyMarker, useMarkerEntity } from './key-marker-wiring';
import {
  changedHeld,
  expiredHeld,
  heldShown,
  releasedHeld,
  settledHeld,
  type HeldValue,
} from './held-value';
import {
  formatValue,
  paramKey,
  sliderRange,
  vectorValue,
  withComponent,
  type ParamRowSpec,
} from './inspector-model';

const send = (id: string, value: ParamValue) =>
  getEngineClient().send({ type: 'param.set', id, value });

function rowTitle(row: ParamRowSpec): string {
  const parts = [row.id];
  if (row.decl.description) parts.push(row.decl.description);
  if (row.midiSlot !== null) parts.push(`MIDI slot ${row.midiSlot + 1}`);
  else if (row.decl.midi) parts.push('MIDI-bindable');
  return parts.join(' — ');
}

function Label({ row }: { row: ParamRowSpec }) {
  return (
    <>
      {row.decl.label}
      {row.midiSlot !== null && <span className="rr-slot-badge">M{row.midiSlot + 1}</span>}
    </>
  );
}

/**
 * A control's shown value: `external` (the engine's, from the HUD) unless the user's change is held
 * (pointer drag, or until the HUD reports it / `HOLD_MS`). `raw` is the HUD value as received.
 */
function useHeldValue<T extends number | number[] | boolean>(raw: unknown, external: T) {
  const [held, setHeld] = useState<HeldValue | null>(null);
  const pointer = useRef(false);
  // A new HUD value may end the hold (adjusted during render, not in an effect).
  const [prevRaw, setPrevRaw] = useState(raw);
  if (raw !== prevRaw) {
    setPrevRaw(raw);
    const settled = settledHeld(held, raw);
    if (settled !== held) setHeld(settled);
  }
  useEffect(() => {
    if (!held || held.until === null) return;
    const t = setTimeout(
      () => setHeld((h) => (h === held ? expiredHeld(h, held.until!) : h)),
      Math.max(0, held.until - Date.now()),
    );
    return () => clearTimeout(t);
  }, [held]);
  return {
    shown: heldShown(held, external),
    change: (v: T) => setHeld(changedHeld(v, pointer.current, Date.now())),
    handlers: {
      onPointerDown: () => void (pointer.current = true),
      onPointerUp: () => {
        pointer.current = false;
        setHeld((h) => releasedHeld(h, Date.now()));
      },
      onPointerCancel: () => {
        pointer.current = false;
        setHeld((h) => releasedHeld(h, Date.now()));
      },
      onBlur: () => {
        pointer.current = false;
        setHeld((h) => releasedHeld(h, Date.now()));
      },
    },
  };
}

function NumberControl({ row, value }: { row: ParamRowSpec; value: unknown }) {
  const d = row.decl;
  const def = typeof d.default === 'number' ? d.default : 0;
  const { shown, change, handlers } = useHeldValue(value, typeof value === 'number' ? value : def);
  const { min, max, step } = sliderRange(d);
  return (
    <>
      <Slider
        testId={`param-${paramKey(row.id)}`}
        label={d.label}
        min={min}
        max={max}
        step={step}
        value={shown}
        valueText={(v) => formatValue(v, d)}
        rootProps={handlers}
        onChange={(v) => {
          change(v);
          send(row.id, v);
        }}
      />
      <ParamKeyMarker
        param={row.id}
        label={d.label}
        shown={() => shown}
        testId={`param-key-${paramKey(row.id)}`}
      />
    </>
  );
}

/** TBK6 (0032 U4 b): the marker of a numeric param row (a colour / vector row has one, L1). */
export function ParamKeyMarker(p: {
  param: string;
  label: string;
  shown: () => number | readonly number[];
  testId: string;
}) {
  const entity = useMarkerEntity();
  const field = useMemo(() => markerFieldOfParam(p.param), [p.param]);
  return (
    <RowKeyMarker
      field={field}
      entity={entity}
      row={{ kind: 'param', param: p.param }}
      label={p.label}
      shown={p.shown}
      testId={p.testId}
    />
  );
}

const COMPONENTS: Record<string, readonly string[]> = {
  color: ['r', 'g', 'b'],
  vec2: ['x', 'y'],
  vec3: ['x', 'y', 'z'],
};

function VectorControl({ row, value }: { row: ParamRowSpec; value: unknown }) {
  const d = row.decl;
  const names = COMPONENTS[d.type] ?? [];
  const def = Array.isArray(d.default) ? (d.default as readonly number[]) : names.map(() => 0);
  const { shown, change, handlers } = useHeldValue(value, vectorValue(value, def));
  const { min, max, step } = sliderRange(d);
  const swatch =
    d.type === 'color'
      ? // token-exempt: a swatch colour computed from the value (data, not look)
        `rgb(${shown.map((c) => Math.round(Math.min(1, c / Math.max(1, max)) * 255)).join(' ')})`
      : null;
  return (
    <div className="rr-vector">
      {names.map((c, i) => (
        <div key={c} className="rr-vector-line">
          <span className="rr-vector-name">{c}</span>
          <Slider
            testId={`param-${paramKey(row.id)}-${c}`}
            label={`${d.label} ${c}`}
            min={min}
            max={max}
            step={step}
            value={shown[i]!}
            rootProps={handlers}
            onChange={(v) => {
              const next = withComponent(shown, i, v);
              change(next);
              send(row.id, next);
            }}
          />
          {/* L1 (0032 U2 b): one marker per vector / colour row (the first line; the others keep an
              empty slot so the sliders stay aligned), keying the whole value like a tuple */}
          {i === 0 ? (
            <ParamKeyMarker
              param={row.id}
              label={d.label}
              shown={() => shown}
              testId={`param-key-${paramKey(row.id)}`}
            />
          ) : (
            <EmptyKeySlot testId={`param-key-${paramKey(row.id)}-${c}`} />
          )}
          {swatch && i === 0 && (
            <span className="rr-swatch" style={{ background: swatch }} aria-hidden />
          )}
        </div>
      ))}
    </div>
  );
}

function BoolControl({ row, value }: { row: ParamRowSpec; value: unknown }) {
  // held like a slider's: a second press before the next HUD tick toggles back
  const { shown, change } = useHeldValue(value, value === true);
  return (
    <Toggle
      on={shown}
      testId={`param-${paramKey(row.id)}`}
      title={`${row.decl.label} on / off (${row.id})`}
      onClick={() => {
        change(!shown);
        send(row.id, !shown);
      }}
    />
  );
}

export function ParamRow({ row, value }: { row: ParamRowSpec; value: unknown }) {
  const d = row.decl;
  let control;
  if (d.type === 'bool') {
    control = <BoolControl row={row} value={value} />;
  } else if (d.type === 'enum') {
    control = (
      <Segmented
        name={d.label}
        options={d.options}
        value={typeof value === 'string' ? value : undefined}
        onPick={(v) => send(row.id, v)}
        testId={(v) => `param-${paramKey(row.id)}-${v}`}
        title={(v) => `${d.label}: ${v} (${row.id})`}
      />
    );
  } else if (d.type === 'float' || d.type === 'int') {
    control = <NumberControl row={row} value={value} />;
  } else {
    control = <VectorControl row={row} value={value} />;
  }
  return (
    <Row label={<Label row={row} />} title={rowTitle(row)} rowKey={row.key}>
      {control}
    </Row>
  );
}
