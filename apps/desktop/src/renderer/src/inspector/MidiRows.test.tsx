// @vitest-environment jsdom
// G-R2 (plan f4-node-graph G1d): a MIDI slot row names the param the output really drives: the
// default target rewritten for the stage-3 lanes of the HUD tick (lane id = entity id).
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { legacyVfxLaneEntity } from '@render-riff/scene';
import type { ProjectMidiTargets } from '../../../shared/project-midi';
import { DEFAULT_MIDI_TARGETS } from '../midi/targets';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const events: Record<string, unknown> = {};
let declared: object[] = [];
const request = () => Promise.resolve({ params: declared });
const heard: Record<string, () => void> = {};
const on = (type: string, cb: () => void) => ((heard[type] = cb), () => void delete heard[type]);
vi.mock('../host/engine-client', () => ({
  useEngineEvent: (type: string) => events[type] ?? null,
  getEngineClient: () => ({ send: () => {}, request, on }),
  subscribeLatest: () => () => {},
  latestEvent: (type: string) => events[type] ?? null,
  getLatest: () => null,
}));

const editorScene: { view: unknown } = { view: null };
vi.mock('../scene/use-editor-scene', () => ({ useEditorScene: () => editorScene.view }));
const changes: [number, unknown][] = [];
let push: (t: ProjectMidiTargets) => void = () => {};
let answer: string | null = null;
// before the page's store is made (its first render)
window.api = {
  midiTargets: {
    get: () => Promise.resolve({ overrides: {}, problems: [] }),
    set: (slot: number, change: unknown) => {
      changes.push([slot, change]);
      return Promise.resolve({ problem: answer });
    },
    onChanged: (cb: typeof push) => ((push = cb), () => {}),
  },
} as never;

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

describe('VM1: the param of a slot is picked in its row', () => {
  const byId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
  const click = (el: Element | null | undefined) =>
    act(async () => {
      el!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
  const state = (overrides: Record<number, string | null>, problems: never[] | object[] = []) =>
    act(() => push({ overrides, problems } as ProjectMidiTargets));
  const render = () => act(() => root.render(<MidiSlotControl slot={0} />));
  beforeEach(() => {
    editorScene.view = {
      scene: {
        entities: [
          legacyVfxLaneEntity('particles', 'free-particles', 'Free Particles'),
          legacyVfxLaneEntity('e-dust', 'free-particles', 'Dust'),
        ],
      },
      runtime: { entities: [] },
    };
    changes.length = 0;
    answer = null;
  });
  afterEach(() => {
    state({});
    editorScene.view = null;
  });

  it("lists the second entity's Throttle by name and asks main for it", async () => {
    render();
    await click(byId('midi-target-0'));
    const search = document.querySelector<HTMLInputElement>('.rr-tpick input')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
        search,
        'dust throttle',
      );
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const hit = [...document.querySelectorAll('.rr-tpick-row')];
    expect(hit).toHaveLength(1);
    expect(hit[0]!.textContent).toContain('Dust');
    await click(hit[0]);
    expect(changes).toEqual([[0, { id: 'vfx.e-dust.throttle' }]]);
    expect(document.querySelector('.rr-tpick')).toBeNull();
    state({ 0: 'vfx.e-dust.throttle' });
    expect(targetText()).toBe('Dust Throttle');
    expect(byId('midi-target-0-menu')!.getAttribute('aria-pressed')).toBe('true');
  });

  it('the menu: back to the default, or nothing', async () => {
    state({ 0: 'vfx.e-dust.throttle' });
    render();
    const run = async (label: string) => {
      await click(byId('midi-target-0-menu'));
      const items = [...byId('midi-target-0-menu-list')!.querySelectorAll('[role="menuitem"]')];
      await click(items.find((e) => e.textContent!.startsWith(label)));
    };
    await run('Unbind');
    await run('Default');
    expect(changes).toEqual([
      [0, { id: null }],
      [0, 'default'],
    ]);
    state({ 0: null });
    expect(targetText()).toBe('unbound');
  });

  it('an entity that is not in the scene is said and kept; back in the scene it is named', () => {
    state({ 0: 'vfx.e-gone.throttle' });
    render();
    expect(targetText()).toBe('Not in scene: vfx.e-gone.throttle');
    expect(byId('midi-target-0')!.dataset['missing']).toBe('true');
    state({ 0: 'vfx.e-dust.throttle' });
    expect(byId('midi-target-0')!.dataset['missing']).toBeUndefined();
    expect(changes).toEqual([]);
  });

  it('S1: a param that lost its range says so, and stops saying it when the range is back', async () => {
    const param = { id: 'vfx.e-dust.g.value', type: 'float', range: null, tuple: 0, value: 1 };
    declared = [param];
    state({ 0: param.id });
    await act(async () => root.render(<MidiSlotControl slot={0} />));
    expect(targetText()).toBe('No range: Dust g.value');
    expect(byId('midi-target-0')!.getAttribute('aria-label')).toContain('no range');
    expect(byId('midi-target-0')!.dataset['missing']).toBe('true');
    declared = [{ ...param, range: { min: 0, max: 1 }, midi: true }];
    await act(async () => heard['vfx.changed']!());
    expect(targetText()).toBe('Dust g.value');
    expect(byId('midi-target-0')!.dataset['missing']).toBeUndefined();
    declared = [];
  });

  it('M3R1 (S1): a material value is picked without the stage-3 view; one that is gone is marked', async () => {
    const id = 'material.wash.roughness';
    const param = { id, type: 'float', range: { min: 0, max: 1 }, tuple: 0, value: 1, midi: true };
    declared = [param];
    const tell = (...materials: string[]) => {
      events['hud.tick'] = { engine: { post: { [id]: 0.5 } }, stage3: null };
      events['material.files'] = { materials: materials.map((m) => ({ id: m })) };
    };
    tell('wash');
    render();
    await click(byId('midi-target-0'));
    const search = document.querySelector<HTMLInputElement>('.rr-tpick input')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
        search,
        'material wash rough',
      );
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click(document.querySelector('.rr-tpick-row'));
    expect(changes).toEqual([[0, { id }]]);
    state({ 0: id });
    await act(async () => {});
    expect(targetText()).toBe(id);
    expect(byId('midi-target-0')!.dataset['missing']).toBeUndefined();
    tell('foam');
    await act(async () => root.render(<MidiSlotControl key="again" slot={0} />));
    expect(targetText()).toBe(`Not in use: ${id}`);
    declared = [];
  });

  it('a malformed slot shows its default and the reason; a failed save says why', async () => {
    render();
    state({}, [{ slot: 0, reason: 'expected a param id or null' }]);
    expect(byId('midi-target-0')!.dataset['target']).toBe(DEFAULT_MIDI_TARGETS[0]);
    expect(byId('midi-target-0-problem')!.textContent).toContain('expected a param id or null');
    state({ 0: 'vfx.e-dust.throttle' });
    expect(byId('midi-target-0-problem')).toBeNull();
    answer = 'EACCES';
    await click(byId('midi-target-0-menu'));
    await click(byId('midi-target-0-menu-list')!.querySelector('[role="menuitem"]'));
    expect(byId('midi-target-0-save-problem')!.textContent).toBe(
      'project.json was not saved: EACCES',
    );
    expect(targetText()).toBe('Dust Throttle'); // not in effect
  });
});
