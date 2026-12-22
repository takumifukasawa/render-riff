// @vitest-environment jsdom
// G-R2 (plan f4-node-graph G1d): a MIDI slot row names the param the output really drives: the
// default target rewritten for the stage-3 lanes of the HUD tick (lane id = entity id).
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_MIDI_TARGETS } from '../midi/targets';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const events: Record<string, unknown> = {};
vi.mock('../host/engine-client', () => ({
  useEngineEvent: (type: string) => events[type] ?? null,
  getEngineClient: () => ({ send: () => {} }),
  subscribeLatest: () => () => {},
  getLatest: () => null,
}));

import { MidiSlotControl } from './MidiRows';

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  for (const k of Object.keys(events)) delete events[k];
});

const targetText = () =>
  host.querySelector<HTMLElement>('[data-testid="midi-target-0"]')?.textContent ?? null;

describe('MIDI slot row target (G-R2)', () => {
  it('stage 3 closed: the default target', () => {
    act(() => root.render(<MidiSlotControl slot={0} />));
    expect(targetText()).toBe(DEFAULT_MIDI_TARGETS[0]);
  });

  it("follows the lane entity that runs the slot's effect", () => {
    events['hud.tick'] = { stage3: { lanes: [{ id: 'sparks', effect: 'pointcloud' }] } };
    act(() => root.render(<MidiSlotControl slot={0} />));
    expect(targetText()).toBe('vfx.sparks.throttle');
  });
});
