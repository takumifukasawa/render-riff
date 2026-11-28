/**
 * A pass whose draws can be switched off (SC02: a system whose scene entity is absent or
 * disabled). Only the draw hooks (`encode`, `drawOpaque`, `drawTransparent`, `drawShadow`) are
 * gated; `prepare`, the compute node (`simulate`), `afterSubmit` and `destroy` run as before, so
 * switching back on draws the current state at once (no reset, no re-simulation).
 */
import type { Pass } from './pass';

const DRAW_HOOKS = ['encode', 'drawOpaque', 'drawTransparent'] as const;

export function gatePass(p: Pass, on: () => boolean): Pass {
  const out: Pass = { ...p };
  for (const k of DRAW_HOOKS) {
    const hook = p[k];
    if (hook) out[k] = (encoder, targets, ctx) => (on() ? hook(encoder, targets, ctx) : undefined);
  }
  const shadow = p.drawShadow;
  if (shadow)
    out.drawShadow = (encoder, targets, ctx) =>
      on() ? shadow.call(p, encoder, targets, ctx) : undefined;
  return out;
}
