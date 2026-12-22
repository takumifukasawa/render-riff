// @vitest-environment jsdom
// G3-6: the Inspector Particles section's Effect row. Choosing an effect is ONE scene op (one undo
// step) on `particles.lane`; without a list (no output) the lane is a Readout; Edit effect opens
// the entity's effect.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Entity } from '@render-riff/scene';
import { testEntity } from '@render-riff/scene/src/test-builders';
import type { VfxListEntry } from '../../../shared/api/methods-vfx';
import { createEditorScene, undoEditorScene } from '../scene/scene-store';
import type { EntityRowCtx } from './EntityRows';
import { laneOptions, ParticlesEffectField, ParticlesLiveField } from './ParticlesRows';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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
});

const emitter: Entity = testEntity({
  id: 'p',
  name: 'Sparks',
  parent: null,
  role: 'particles',
  data: { lane: 'sparks' },
  components: [],
});

const LIST: VfxListEntry[] = [
  { name: 'sparks', status: 'ok', lanes: ['p'] },
  { name: 'dust', status: 'ok', lanes: [] },
  { name: 'pointcloud', status: 'builtin', lanes: [] },
];

function draw(effects: readonly VfxListEntry[], onEdit = vi.fn(), laneValue = 'sparks') {
  const ent =
    laneValue === 'sparks'
      ? emitter
      : testEntity({
          id: 'p',
          name: 'Sparks',
          parent: null,
          role: 'particles',
          data: { lane: laneValue },
          components: [],
        });
  const store = createEditorScene('main', { version: 8, entities: [ent] } as never);
  const render = () => {
    const entity = store.doc.scene.entities.find((e) => e.id === 'p')!;
    const ctx: EntityRowCtx = { entity, store, readOnly: false };
    act(() => root.render(<ParticlesEffectField ctx={ctx} effects={effects} onEdit={onEdit} />));
  };
  render();
  return { store, render, onEdit };
}

const lane = (store: ReturnType<typeof draw>['store']) =>
  store.doc.scene.entities[0]!.components.find((c) => c.type === 'particles')!.data['lane'];

describe('Inspector Particles Effect row (G3-6)', () => {
  it('choosing an effect writes particles.lane as one scene op (one undo step)', () => {
    const { store, render } = draw(LIST);
    const select = host.querySelector<HTMLElement>('[data-testid="inspector-particles-lane"]')!;
    expect(select.getAttribute('role')).toBe('combobox');
    expect(select.dataset['value']).toBe('sparks');
    act(() => select.click());
    act(() =>
      document.body
        .querySelector<HTMLElement>('[data-testid="inspector-particles-lane-option-dust"]')!
        .click(),
    );
    expect(lane(store)).toBe('dust');
    expect(store.doc.undo).toHaveLength(1);
    undoEditorScene(store);
    expect(lane(store)).toBe('sparks');
    render();
    expect(
      host.querySelector<HTMLElement>('[data-testid="inspector-particles-lane"]')!.dataset['value'],
    ).toBe('sparks');
  });

  it('no list (no output): the lane stays a read-only Readout', () => {
    draw([]);
    const el = host.querySelector<HTMLElement>('[data-testid="inspector-particles-lane"]')!;
    expect(el.getAttribute('role')).toBeNull();
    expect(el.textContent).toBe('sparks');
  });

  // G-R2 (review-G-spec #6): the Readout does not pass for a fixed value: the row says why
  it('no list: the row says why there is no choice (the output is not running)', () => {
    draw([]);
    const why = host.querySelector<HTMLElement>('[data-testid="inspector-particles-lane-why"]');
    expect(why?.textContent).toBe('output not running');
    expect(why?.className).toContain('rr-readout-muted');
  });

  it('with a list there is no reason line', () => {
    draw(LIST);
    expect(host.querySelector('[data-testid="inspector-particles-lane-why"]')).toBeNull();
  });

  it('Edit effect opens the entity effect', () => {
    const { onEdit } = draw([]);
    act(() => host.querySelector<HTMLElement>('[data-testid="inspector-particles-edit"]')!.click());
    expect(onEdit).toHaveBeenCalledWith('sparks');
  });

  it('options: plain names, a bad file marked, an unknown lane kept first', () => {
    expect(laneOptions(LIST, 'sparks').map((o) => o.label)).toEqual([
      'sparks',
      'dust',
      'pointcloud',
    ]);
    expect(
      laneOptions([{ name: 'x', status: 'bad', lanes: [] }], 'gone').map((o) => o.label),
    ).toEqual(['gone', 'x (bad)']);
  });
});

describe('Inspector Particles live rows (G3-7)', () => {
  const ctx = (): EntityRowCtx => ({
    entity: emitter,
    store: createEditorScene('main', { version: 8, entities: [emitter] } as never),
    readOnly: false,
  });
  it('one row per live param of this entity, on vfx.<entity>.<module>.<param>', () => {
    const lane = {
      decls: [
        {
          id: 'drag.coefficient',
          label: 'drag coefficient',
          type: 'float' as const,
          default: 1,
          min: 0,
          max: 4,
          midi: true,
        },
        { id: 'wind.on', label: 'wind on', type: 'bool' as const, default: false, midi: true },
      ],
      values: { 'drag.coefficient': 2.3, 'wind.on': true },
    };
    act(() => root.render(<ParticlesLiveField ctx={ctx()} lane={lane} />));
    expect(host.querySelector('[data-testid="param-vfx-p-drag-coefficient"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="param-vfx-p-wind-on"]')).not.toBeNull();
  });

  it('no live values: one muted line', () => {
    act(() => root.render(<ParticlesLiveField ctx={ctx()} lane={null} />));
    expect(host.textContent).toContain('Not running');
    expect(host.querySelector('[data-testid="inspector-particles-live"]')).toBeNull();
  });

  it('no live values: the line says why (U5)', () => {
    const why = { text: 'Stage 3 is closed', tip: 'Open it' };
    act(() => root.render(<ParticlesLiveField ctx={ctx()} lane={null} why={why} />));
    expect(host.textContent).toContain('Not running: Stage 3 is closed');
  });
});

describe('FX-FP: the free particles and an unknown effect in the Effect row', () => {
  const WITH_FREE: VfxListEntry[] = [
    ...LIST,
    { name: 'freeParticles', status: 'builtin', lanes: [] },
  ];

  it('lane free-particles: Edit effect opens effect freeParticles; the option keeps the lane value', () => {
    const { onEdit, store } = draw(WITH_FREE, vi.fn(), 'free-particles');
    const select = host.querySelector<HTMLElement>('[data-testid="inspector-particles-lane"]')!;
    expect(select.dataset['value']).toBe('free-particles');
    expect(host.querySelector('[data-testid="inspector-particles-lane-why"]')).toBeNull();
    act(() => host.querySelector<HTMLElement>('[data-testid="inspector-particles-edit"]')!.click());
    expect(onEdit).toHaveBeenCalledWith('freeParticles');
    expect(laneOptions(WITH_FREE, 'free-particles').map((o) => o.value)).toEqual([
      'sparks',
      'dust',
      'pointcloud',
      'free-particles',
    ]);
    expect(lane(store)).toBe('free-particles');
  });

  it('an effect vfx.list does not know: the reason instead of an Edit effect that fails', () => {
    const { onEdit } = draw(LIST, vi.fn(), 'gone');
    const why = host.querySelector<HTMLElement>('[data-testid="inspector-particles-lane-why"]');
    expect(why?.textContent).toBe('no effect file');
    expect(why?.className).toContain('rr-readout-muted');
    const edit = host.querySelector<HTMLButtonElement>('[data-testid="inspector-particles-edit"]')!;
    expect(edit.disabled).toBe(true);
    act(() => edit.click());
    expect(onEdit).not.toHaveBeenCalled();
    // the Select stays: choosing a listed effect fixes it
    expect(
      host
        .querySelector<HTMLElement>('[data-testid="inspector-particles-lane"]')!
        .getAttribute('role'),
    ).toBe('combobox');
  });
});
