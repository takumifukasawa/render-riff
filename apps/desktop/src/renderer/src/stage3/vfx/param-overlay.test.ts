import { describe, expect, it } from 'vitest';
import {
  PENDING_MAX_TICKS,
  createParamOverlay,
  readParamOverlay,
  tickParamOverlay,
  writeParamOverlay,
} from './param-overlay';

describe('HUD param overlay (own writes over the engine ticks)', () => {
  it('shows a write at once, before any tick carries it', () => {
    const o = writeParamOverlay(createParamOverlay({ t: 1 }), 't', 0.9);
    expect(readParamOverlay(o, 't')).toBe(0.9);
  });

  it('keeps the write over a tick the engine sent before it applied the write (stale tick)', () => {
    // CS03: hud.spec "toggle a lane": the slider jumped back to the stale value and the next
    // key press stepped from it, so 5 presses from 1 ended above 0.5
    let o = createParamOverlay({ t: 1 });
    o = writeParamOverlay(o, 't', 0.9);
    o = tickParamOverlay(o, { t: 1 });
    expect(readParamOverlay(o, 't')).toBe(0.9);
    o = writeParamOverlay(o, 't', 0.8);
    // the engine has the first write only
    o = tickParamOverlay(o, { t: 0.9 });
    expect(readParamOverlay(o, 't')).toBe(0.8);
    // a tick older than both writes still does not win
    o = tickParamOverlay(o, { t: 1 });
    expect(readParamOverlay(o, 't')).toBe(0.8);
  });

  it('drops the write once a tick carries it (then the engine value shows)', () => {
    let o = writeParamOverlay(createParamOverlay({ t: 1 }), 't', 0.5);
    o = tickParamOverlay(o, { t: 0.5 });
    expect(o.pending.size).toBe(0);
    o = tickParamOverlay(o, { t: 0.7 }); // e.g. a MIDI knob later
    expect(readParamOverlay(o, 't')).toBe(0.7);
  });

  it('a value nobody of ours sent (another writer, e.g. MIDI) wins: last writer wins', () => {
    let o = writeParamOverlay(createParamOverlay({ t: 1 }), 't', 0.5);
    o = tickParamOverlay(o, { t: 0.25 });
    expect(readParamOverlay(o, 't')).toBe(0.25);
  });

  it('a write the engine never reflects is dropped after PENDING_MAX_TICKS ticks', () => {
    let o = writeParamOverlay(createParamOverlay({ t: 1 }), 't', 0.5);
    for (let i = 0; i < PENDING_MAX_TICKS - 1; i++) o = tickParamOverlay(o, { t: 1 });
    expect(readParamOverlay(o, 't')).toBe(0.5);
    o = tickParamOverlay(o, { t: 1 });
    expect(readParamOverlay(o, 't')).toBe(1);
  });

  it('numbers compare with a tolerance (the engine may store 0.30000000000000004)', () => {
    let o = writeParamOverlay(createParamOverlay({ t: 1 }), 't', 0.3);
    o = tickParamOverlay(o, { t: 0.1 + 0.2 });
    expect(o.pending.size).toBe(0);
  });

  it('other ids follow the ticks', () => {
    let o = writeParamOverlay(createParamOverlay({ t: 1, u: true }), 't', 0.5);
    o = tickParamOverlay(o, { t: 1, u: false });
    expect(readParamOverlay(o, 'u')).toBe(false);
  });
});
