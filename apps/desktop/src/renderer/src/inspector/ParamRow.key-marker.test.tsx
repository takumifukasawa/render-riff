// @vitest-environment jsdom
// TBK6 (decision 0032 U4 b): numeric ParamRows get a marker (a slider each for a colour / vector),
// the other param rows none; a param without a track is blocked and sends nothing.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { markerPage, type MarkerPage } from './key-marker-fixtures';
import { KeyMarkerWiringProvider, type KeyClick } from './key-marker-wiring';
import { ParamRow } from './ParamRow';
import type { ParamRowSpec } from './inspector-model';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let p: MarkerPage;
let clicks: KeyClick[];
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  p = markerPage();
  clicks = [];
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const spec = (id: string, decl: Record<string, unknown>): ParamRowSpec =>
  ({ kind: 'param', key: id, label: String(decl.label), id, decl, midiSlot: null }) as never;

function render(rows: ParamRowSpec[]) {
  act(() =>
    root.render(
      <KeyMarkerWiringProvider wiring={{ store: p.store, key: (c) => void clicks.push(c) }}>
        {rows.map((r) => (
          <ParamRow key={r.key} row={r} value={undefined} />
        ))}
      </KeyMarkerWiringProvider>,
    ),
  );
}
const down = (el: Element) =>
  act(() => {
    el.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 }));
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
  });
const markers = () => [...host.querySelectorAll<HTMLElement>('[data-slot="key-marker"]')];

describe('key markers on param rows (0032 U4 b)', () => {
  it('float: one marker; bool / enum: none; vec3: one per channel', () => {
    render([
      spec('bloom.strength', { type: 'float', label: 'Strength', default: 0, min: 0, max: 1 }),
      spec('fx.on', { type: 'bool', label: 'On', default: false }),
      spec('fx.mode', { type: 'enum', label: 'Mode', options: ['a', 'b'], default: 'a' }),
      spec('fx.dir', { type: 'vec3', label: 'Dir', default: [0, 0, 0], min: -1, max: 1 }),
    ]);
    expect(markers().map((m) => m.dataset.testid)).toEqual([
      'param-key-bloom-strength',
      'param-key-fx-dir-x',
      'param-key-fx-dir-y',
      'param-key-fx-dir-z',
    ]);
  });

  it('a param without a track is blocked and a press sends nothing', () => {
    render([
      spec('bloom.strength', { type: 'float', label: 'Strength', default: 0, min: 0, max: 1 }),
    ]);
    const m = markers()[0]!;
    expect(m.dataset.state).toBe('untracked');
    expect(m.dataset.blocked).toMatch(/track/);
    down(m);
    expect(clicks).toHaveLength(0);
  });
});
