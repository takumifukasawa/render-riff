// @vitest-environment jsdom
// The VFX panel's Throttle row: writes the lane's param, keeps its write over a stale tick, and
// says why when there is no lane value to drive.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ThrottleRowView } from './ThrottleRow';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ID = 'vfx.free-particles.throttle';
let host: HTMLDivElement;
let root: Root;
const send = vi.fn();
const q = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const draw = (
  target: Parameters<typeof ThrottleRowView>[0]['target'],
  params: Record<string, number> | null,
) =>
  act(() =>
    root.render(<ThrottleRowView target={target} hud={params && { params }} send={send} />),
  );

beforeEach(() => {
  send.mockClear();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

it('writes the lane param and shows it over a tick that does not carry it yet', () => {
  const lane = { lane: 'free-particles' };
  draw(lane, { [ID]: 0 });
  const slider = q('vfx-stack-throttle-slider')!;
  expect(slider.getAttribute('aria-valuenow')).toBe('0');
  act(() => {
    slider.focus();
    slider.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
  });
  expect(send).toHaveBeenCalledWith({ type: 'param.set', id: ID, value: 1 });
  draw(lane, { [ID]: 0 });
  expect(q('vfx-stack-throttle-slider')!.getAttribute('aria-valuenow')).toBe('1');
});

it('says why there is no slider', () => {
  draw({ why: 'No entity uses this effect' }, { [ID]: 0 });
  expect(q('vfx-stack-throttle-why')!.textContent).toBe('No entity uses this effect');
  draw({ lane: 'free-particles' }, null);
  expect(q('vfx-stack-throttle-why')!.textContent).toContain('Stage 3');
  draw({ lane: 'new' }, { [ID]: 0 });
  expect(q('vfx-stack-throttle-why')!.textContent).toContain('Waiting');
  draw({ lane: 'new', off: true }, { [ID]: 0 });
  expect(q('vfx-stack-throttle-why')!.textContent).toBe('This entity is off');
  expect(q('vfx-stack-throttle-slider')).toBeNull();
});
