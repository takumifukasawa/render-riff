import { useRef } from 'react';
import type { RemoteParamInfo } from '@render-riff/frame-format';
import { dragValue, formatValue, rangeText, toggleNext } from './model';

export type ControlProps = {
  params: RemoteParamInfo[];
  n: number[];
  held: boolean[];
  enabled: boolean;
  reason: string | null;
  onDown(ids: string[]): void;
  onMove(writes: Record<string, number>): void;
  onUp(ids: string[]): void;
  onPress(id: string): void;
};

const tile =
  'flex min-h-[44px] flex-col gap-1 rounded bg-neutral-900/60 p-2 text-xs backdrop-blur-sm';

function Head({ p, held, value }: { p: RemoteParamInfo; held: boolean; value: string }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="truncate font-medium">{p.label}</span>
      {held && (
        <span
          data-testid="tl-mark"
          className="rounded bg-amber-500 px-1 text-[10px] font-bold text-black"
        >
          TL
        </span>
      )}
      <span className="tabular-nums">{value}</span>
    </div>
  );
}

function Reason({ reason }: { reason: string | null }) {
  return reason ? <span className="text-[10px] text-red-300">{reason}</span> : null;
}

/** Horizontal fader. Relative: dragging moves the value by the finger's travel from the touch start. */
export function Fader(props: ControlProps) {
  const [p] = props.params;
  const track = useRef<HTMLDivElement>(null);
  const start = useRef<{ x: number; n: number } | null>(null);
  if (!p) return null;
  const n = props.n[0] ?? 0;
  return (
    <div className={`${tile} ${props.enabled ? '' : 'opacity-50'}`} data-testid={`fader-${p.id}`}>
      <Head p={p} held={props.held[0] ?? false} value={formatValue(p, n)} />
      <div
        ref={track}
        className="relative h-11 touch-none rounded bg-neutral-800/80"
        onPointerDown={(e) => {
          if (!props.enabled) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          start.current = { x: e.clientX, n };
          props.onDown([p.id]);
        }}
        onPointerMove={(e) => {
          const s = start.current;
          if (!s || !track.current) return;
          props.onMove({
            [p.id]: dragValue(s.n, s.x, e.clientX, track.current.getBoundingClientRect().width),
          });
        }}
        onPointerUp={() => {
          if (start.current) props.onUp([p.id]);
          start.current = null;
        }}
        onPointerCancel={() => {
          if (start.current) props.onUp([p.id]);
          start.current = null;
        }}
      >
        <div
          className="absolute inset-y-0 left-0 rounded bg-sky-600/80"
          style={{ width: `${n * 100}%` }}
        />
      </div>
      <span className="text-[10px] text-neutral-400">{rangeText(p)}</span>
      <Reason reason={props.reason} />
    </div>
  );
}

/** Relative XY pad: the pad's width / height is the full range of x / y. */
export function XYPad(props: ControlProps) {
  const [px, py] = props.params;
  const pad = useRef<HTMLDivElement>(null);
  const start = useRef<{ x: number; y: number; nx: number; ny: number } | null>(null);
  if (!px || !py) return null;
  const nx = props.n[0] ?? 0;
  const ny = props.n[1] ?? 0;
  const end = () => {
    if (start.current) props.onUp([px.id, py.id]);
    start.current = null;
  };
  return (
    <div className={`${tile} ${props.enabled ? '' : 'opacity-50'}`} data-testid={`xy-${px.id}`}>
      <Head p={px} held={props.held[0] ?? false} value={formatValue(px, nx)} />
      <Head p={py} held={props.held[1] ?? false} value={formatValue(py, ny)} />
      <div
        ref={pad}
        className="relative h-28 touch-none rounded bg-neutral-800/80"
        onPointerDown={(e) => {
          if (!props.enabled) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          start.current = { x: e.clientX, y: e.clientY, nx, ny };
          props.onDown([px.id, py.id]);
        }}
        onPointerMove={(e) => {
          const s = start.current;
          if (!s || !pad.current) return;
          const r = pad.current.getBoundingClientRect();
          props.onMove({
            [px.id]: dragValue(s.nx, s.x, e.clientX, r.width),
            // Up = more.
            [py.id]: dragValue(s.ny, -s.y, -e.clientY, r.height),
          });
        }}
        onPointerUp={end}
        onPointerCancel={end}
      >
        <div
          className="absolute h-3 w-3 -translate-x-1/2 translate-y-1/2 rounded-full bg-sky-400"
          style={{ left: `${nx * 100}%`, bottom: `${ny * 100}%` }}
        />
      </div>
      <Reason reason={props.reason} />
    </div>
  );
}

/** bool flips, enum cycles to the next option. One tap = one write. */
export function Toggle(props: ControlProps) {
  const [p] = props.params;
  if (!p) return null;
  const n = props.n[0] ?? 0;
  const on = p.type === 'bool' ? n >= 0.5 : true;
  return (
    <button
      type="button"
      disabled={!props.enabled}
      aria-pressed={p.type === 'bool' ? on : undefined}
      data-testid={`toggle-${p.id}`}
      className={`${tile} min-h-[64px] text-left disabled:opacity-50 ${on ? 'bg-sky-700/70' : ''}`}
      onClick={() => {
        props.onDown([p.id]);
        props.onMove({ [p.id]: toggleNext(p, n) });
        props.onUp([p.id]);
      }}
    >
      <Head p={p} held={props.held[0] ?? false} value={formatValue(p, n)} />
      <Reason reason={props.reason} />
    </button>
  );
}

/** Trigger: every tap is sent (no coalescing). */
export function PressButton(props: ControlProps) {
  const [p] = props.params;
  if (!p) return null;
  return (
    <button
      type="button"
      disabled={!props.enabled}
      data-testid={`button-${p.id}`}
      className={`${tile} min-h-[64px] items-center justify-center bg-neutral-700/80 text-sm font-medium active:bg-sky-600 disabled:opacity-50`}
      onClick={() => props.onPress(p.id)}
    >
      {p.label}
      <Reason reason={props.reason} />
    </button>
  );
}
