/** Test fixtures for the Curves painter (tokens, recording context). Not exported to the app. */
import type { TimelineTokens } from '../kit';

export const curveTokens: TimelineTokens = {
  laneBg: 'laneBg',
  laneAlt: 'laneAlt',
  laneLine: 'laneLine',
  rulerBg: 'rulerBg',
  rulerTick: 'rulerTick',
  rulerFg: 'rulerFg',
  clipFill: 'clipFill',
  clipEdge: 'clipEdge',
  ease: 'ease',
  key: 'key',
  keyEdge: 'keyEdge',
  marker: 'marker',
  end: 'end',
  afterEnd: 'afterEnd',
  keySelected: 'keySelected',
  clipSelected: 'clipSelected',
  invalid: 'invalid',
  curves: {
    x: 'cx',
    y: 'cy',
    z: 'cz',
    w: 'cw',
    scalar: ['s1', 's2', 's3', 's4', 's5', 's6', 's7', 's8'],
    grid: 'grid',
    zero: 'zero',
    handle: 'handle',
    easeShade: 'easeShade',
  },
  rowH: 24,
  endDash: 4,
  rulerH: 24,
  keyR: 4,
  clipInset: 3,
  tickMinor: 4,
  tickMajor: 8,
  // token-exempt: test fixture tokens
  font: '11px sans-serif',
  lineW: 1,
};

export type Call = {
  op: string;
  args: unknown[];
  fillStyle: string;
  strokeStyle: string;
  alpha?: number;
};

/** A 2D context that records every call with the colours current at that moment. */
export function recordingCtx(): { ctx: CanvasRenderingContext2D; calls: Call[] } {
  const calls: Call[] = [];
  const state: Record<string, unknown> = { fillStyle: '', strokeStyle: '' };
  const ctx = new Proxy(state, {
    get(target, prop: string) {
      if (prop in target) return target[prop];
      if (prop === 'measureText') return (text: string) => ({ width: text.length * 6 });
      return (...args: unknown[]) => {
        calls.push({
          op: prop,
          args,
          fillStyle: String(target.fillStyle),
          strokeStyle: String(target.strokeStyle),
          // LS2b: the alpha only once the painter set one (ghosts)
          ...(target.globalAlpha !== undefined ? { alpha: target.globalAlpha as number } : {}),
        });
      };
    },
    set(target, prop: string, v) {
      target[prop] = v;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
  return { ctx, calls };
}
