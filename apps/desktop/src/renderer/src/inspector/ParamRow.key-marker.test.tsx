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
  it('float: one marker; bool / enum: none; vec3: one marker for the row (L1)', () => {
    render([
      spec('bloom.strength', { type: 'float', label: 'Strength', default: 0, min: 0, max: 1 }),
      spec('fx.on', { type: 'bool', label: 'On', default: false }),
      spec('fx.mode', { type: 'enum', label: 'Mode', options: ['a', 'b'], default: 'a' }),
      spec('fx.dir', { type: 'vec3', label: 'Dir', default: [0, 0, 0], min: -1, max: 1 }),
    ]);
    expect(markers().map((m) => m.dataset.testid)).toEqual([
      'param-key-bloom-strength',
      'param-key-fx-dir',
    ]);
    // the other two lines keep an empty slot, so the sliders stay aligned
    expect(host.querySelectorAll('.rr-key-marker-empty')).toHaveLength(2);
  });

  it('a param without a track is blocked and a press sends nothing', () => {
    render([
      spec('bloom.strength', { type: 'float', label: 'Strength', default: 0, min: 0, max: 1 }),
    ]);
    const m = markers()[0]!;
    expect(m.dataset.state).toBe('untracked');
    expect(m.dataset.blocked).toMatch(/Scene params/);
    down(m);
    expect(clicks).toHaveLength(0);
  });

  it('L1: a colour row has one marker; its click keys the whole value, no channel', () => {
    p = markerPage({ param: 'fx.tint' });
    render([
      spec('fx.tint', { type: 'color', label: 'Tint', default: [1, 0.5, 0.25], min: 0, max: 1 }),
    ]);
    expect(markers()).toHaveLength(1);
    down(markers()[0]!);
    expect(clicks).toHaveLength(1);
    expect(clicks[0]).toMatchObject({
      row: { kind: 'param', param: 'fx.tint' },
      label: 'Tint',
      shown: [1, 0.5, 0.25],
    });
    expect(clicks[0]!.row).not.toHaveProperty('channel');
  });

  it('M2: with nothing selected a param with a track has a live marker (params are global)', () => {
    p = markerPage({ param: 'bloom.strength' });
    p.page.primary = null;
    render([
      spec('bloom.strength', { type: 'float', label: 'Strength', default: 0, min: 0, max: 1 }),
    ]);
    const m = markers()[0]!;
    expect(m.dataset.state).toBe('keyed');
    expect(m.dataset.blocked).toBeUndefined();
    down(m);
    expect(clicks).toHaveLength(1);
    expect(clicks[0]).toMatchObject({ entity: '', action: 'remove' });
  });
});
