/**
 * One inspector row generated from a param declaration (U03): bool = toggle, enum = one button per
 * option, float / int = slider + readout, color / vec = one slider per component. Every change is
 * `param.set` (the same message MIDI and the keys use); the shown value follows the 4 Hz
 * `hud.tick` except while a slider is dragged, and briefly after a key / release until the HUD
 * reports the sent value (`held-value.ts`): a focused slider still shows MIDI / external changes. Test ids: `param-<id with . -> ->` (+ `-<option>`
 * for an enum, `-r|g|b` / `-x|y|z` for a component).
 */
import { useEffect, useRef, useState } from 'react';
import type { ParamValue } from '@render-riff/params';
import { getEngineClient } from '../host/engine-client';
import { RANGE_CLASS, Row, Segmented, Toggle } from './controls';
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
      {row.midiSlot !== null && (
        <span className="text-vj-panel-fg ml-1 font-mono text-[11px]">M{row.midiSlot + 1}</span>
      )}
    </>
  );
}

/**
 * A slider's shown value: `external` (the engine's, from the HUD) unless the user's change is held
 * (pointer drag, or until the HUD reports it / `HOLD_MS`). `raw` is the HUD value as received.
 */
function useHeldValue<T extends number | number[]>(raw: unknown, external: T) {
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
      <input
        type="range"
        data-testid={`param-${paramKey(row.id)}`}
        aria-label={d.label}
        min={min}
        max={max}
        step={step}
        value={shown}
        className={RANGE_CLASS}
        onChange={(e) => {
          const v = Number(e.target.value);
          change(v);
          send(row.id, v);
        }}
        {...handlers}
      />
      <span className="text-vj-panel-fg w-16 shrink-0 text-right font-mono text-xs tabular-nums">
        {formatValue(shown, d)}
      </span>
    </>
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
      ? `rgb(${shown.map((c) => Math.round(Math.min(1, c / Math.max(1, max)) * 255)).join(' ')})`
      : null;
  return (
    <div className="flex w-full min-w-0 flex-col">
      {names.map((c, i) => (
        <label key={c} className="flex min-w-0 items-center gap-1">
          <span className="text-vj-panel-fg-muted w-3 text-xs">{c}</span>
          <input
            type="range"
            data-testid={`param-${paramKey(row.id)}-${c}`}
            aria-label={`${d.label} ${c}`}
            min={min}
            max={max}
            step={step}
            value={shown[i]}
            className={RANGE_CLASS}
            onChange={(e) => {
              const next = withComponent(shown, i, Number(e.target.value));
              change(next);
              send(row.id, next);
            }}
            {...handlers}
          />
          <span className="text-vj-panel-fg w-10 shrink-0 text-right font-mono text-xs tabular-nums">
            {shown[i]!.toFixed(2)}
          </span>
          {swatch && i === 0 && (
            <span
              className="border-vj-control-border h-4 w-4 shrink-0 rounded-sm border"
              style={{ background: swatch }}
              aria-hidden
            />
          )}
        </label>
      ))}
    </div>
  );
}

export function ParamRow({ row, value }: { row: ParamRowSpec; value: unknown }) {
  const d = row.decl;
  let control;
  if (d.type === 'bool') {
    const on = value === true;
    control = (
      <Toggle
        on={on}
        testId={`param-${paramKey(row.id)}`}
        title={`${d.label} on / off (${row.id})`}
        onClick={() => send(row.id, !on)}
      >
        {on ? 'on' : 'off'}
      </Toggle>
    );
  } else if (d.type === 'enum') {
    control = (
      <Segmented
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
