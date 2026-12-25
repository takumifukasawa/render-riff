// @vitest-environment jsdom
// AF1: a bool param pressed again before the HUD (4 Hz) reports the first press toggles back.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ParamRowSpec } from './inspector-model';

const sent = vi.hoisted((): { id: string; value: unknown }[] => []);
vi.mock('../host/engine-client', async (load) => ({
  ...(await load<object>()),
  getEngineClient: () => ({ send: (c: { id: string; value: unknown }) => void sent.push(c) }),
}));
const { ParamRow } = await import('./ParamRow');

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.useFakeTimers();
  sent.length = 0;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});

const row = {
  kind: 'param',
  key: 'fx.on',
  label: 'On',
  id: 'fx.on',
  decl: { type: 'bool', label: 'On', default: false },
  midiSlot: null,
} as unknown as ParamRowSpec;
const hud = (value: unknown) => act(() => root.render(<ParamRow row={row} value={value} />));
const button = () => host.querySelector<HTMLElement>('[data-testid="param-fx-on"]')!;
const press = () => act(() => button().click());
const values = () => sent.map((c) => c.value);

describe('a bool param row', () => {
  it('two quick presses toggle twice', () => {
    hud(false);
    press();
    press();
    expect(values()).toEqual([true, false]);
  });

  it('follows the HUD again once it reported the press, or when the hold ends', () => {
    hud(false);
    press();
    hud(true);
    hud(false); // MIDI turned it off
    press();
    expect(values()).toEqual([true, true]);
    act(() => void vi.advanceTimersByTime(1000)); // never reported: the engine's value counts
    press();
    expect(values()).toEqual([true, true, true]);
  });
});
