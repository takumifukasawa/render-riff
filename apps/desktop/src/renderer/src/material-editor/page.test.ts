// M3R2: the drags of the material screen (page.ts) against a fake output: which live values are left
// when the output reloads, the file changes or another material is selected in between.
import { describe, expect, it } from 'vitest';
import type { ShaderApiParam } from '../../../shared/api/doc-schemas';
import { engineDocChanges } from '../doc-edit/engine-io';
import { beginDocDrag, cancelDocDrag, endDocDrag, moveDocDrag } from '../doc-edit/store';
import { createSelection, setSelection } from '../selection/selection';
import { selectMaterial } from '../selection/material-selection';
import { createFakeOutput } from './fake-output';
import { createMaterialLive, liveMaterialValue, tickMaterialLive } from './live';
import { backToFileValue } from './live-actions';
import { rowView } from './model';
import { connectMaterialEdit, createMaterialEdit } from './page';

const later = () => new Promise((r) => setTimeout(r, 0));
const ROUGH = 'material.wash.roughness';
const TINT: ShaderApiParam = { name: 'tint', type: 'vec4', default: [1, 1, 1, 1], doc: '' };
const TINT_X: ShaderApiParam = { name: 'tint_x', type: 'float', default: 9, doc: '' };

async function setup(params: ShaderApiParam[] = [TINT]) {
  const { out, client } = createFakeOutput(
    {
      wash: { version: 1, id: 'wash', values: { roughness: 0.3 } },
      veil: { version: 1, id: 'veil' },
    },
    params,
  );
  const live = createMaterialLive();
  let clock = 0;
  const s = createMaterialEdit(
    client,
    live,
    () => {},
    () => clock,
  );
  const selection = createSelection();
  selectMaterial(selection, 'wash');
  let up: (v: boolean) => void = () => {};
  connectMaterialEdit(s, selection, {
    isShown: () => true,
    subscribeShown: () => () => {},
    subscribeLink: (cb) => ((up = cb), cb(true), () => {}),
    subscribeChanged: engineDocChanges(client, 'material'),
  });
  await later();
  const tick = () => tickMaterialLive(live, out.tick(), (clock += 250));
  tick();
  return {
    ...{ s, live, out, tick, selection },
    /** The output window reloads: its page, then the link of the new one. */
    down: () => {
      tickMaterialLive(live, null, clock);
      up(false);
    },
    up: () => up(true),
    file: (roughness: number) => out.put('wash', { version: 1, id: 'wash', values: { roughness } }),
    drag: (field: string, value: number | number[], shown?: number) => {
      expect(beginDocDrag(s, field, shown)).toBe(true);
      moveDocDrag(s, value);
    },
  };
}

describe('C1: an output reload in mid-drag', () => {
  for (const first of ['get', 'tick'] as const)
    it(`gives back the value from before the drag (the ${first} arrives first)`, async () => {
      const t = await setup();
      t.drag('roughness', 0.9);
      t.drag('tint', [0, 0, 0, 0]);
      expect(t.out.live[ROUGH]).toBe(0.3); // (a second drag ends the first)
      cancelDocDrag(t.s);
      t.drag('roughness', 0.9);
      t.down();
      t.up();
      if (first === 'tick') t.tick();
      await later();
      if (first === 'get') t.tick();
      expect(t.out.live[ROUGH]).toBe(0.3);
      expect(liveMaterialValue(t.live, 'wash', { name: 'roughness', vec4: false })).toBe(0.3);
    });

  it('all four numbers of a vec4; a live value that was not the file`s', async () => {
    const t = await setup();
    t.drag('tint', [0, 0, 0, 0]);
    t.down();
    t.up();
    await later();
    const tint = ['x', 'y', 'z', 'w'].map((a) => t.out.live[`material.wash.tint_${a}`]);
    expect(tint).toEqual([1, 1, 1, 1]);
    t.out.live[ROUGH] = 0.75;
    t.tick();
    t.drag('roughness', 0.9, 0.75);
    t.down();
    t.up();
    await later();
    expect(t.out.live[ROUGH]).toBe(0.75);
  });

  it('writes nothing for a drag that wrote nothing', async () => {
    const t = await setup();
    t.down();
    t.up();
    await later(); // no tick yet: the live params are not known
    t.drag('roughness', 0.9);
    cancelDocDrag(t.s);
    expect(t.out.sent).toEqual([]);
  });
});

describe('C3: the file changes during a drag, then Esc', () => {
  it('(a) an outside edit: the new value of the file', async () => {
    const t = await setup();
    t.drag('roughness', 0.9);
    t.file(0.6);
    await later();
    moveDocDrag(t.s, 0.95);
    cancelDocDrag(t.s);
    expect(t.out.live[ROUGH]).toBe(0.6);
  });

  it('(b) an undo still on its way when the drag began', async () => {
    const t = await setup();
    t.file(0.7);
    await later();
    t.tick();
    t.drag('roughness', 0.9, 0.7);
    t.file(0.3); // the undo is done
    await later();
    cancelDocDrag(t.s);
    expect(t.out.live[ROUGH]).toBe(0.3);
  });

  it('a live value that was not the file`s stays; one that is it but for rounding follows', async () => {
    const t = await setup();
    t.drag('roughness', 0.9, 0.75);
    t.file(0.6);
    await later();
    cancelDocDrag(t.s);
    expect(t.out.live[ROUGH]).toBe(0.75);
    t.drag('roughness', 0.9, 0.6 + 1e-9);
    t.file(0.4);
    await later();
    cancelDocDrag(t.s);
    expect(t.out.live[ROUGH]).toBe(0.4);
  });
});

describe('MT1: a second drag of the value before the save of the first is done', () => {
  const twice = async () => {
    const t = await setup();
    t.drag('roughness', 0.5);
    const first = endDocDrag(t.s);
    t.drag('roughness', 0.7);
    expect(await first).toBe(true);
    await later();
    expect(t.out.files['wash']!.values).toEqual({ roughness: 0.5 });
    expect(t.out.live[ROUGH]).toBe(0.7); // not the first drag's
    return t;
  };

  it('the output keeps the dragged value; released, the file has it and may change it again', async () => {
    const t = await twice();
    expect(await endDocDrag(t.s)).toBe(true);
    expect([t.out.files['wash']!.values, t.out.live[ROUGH]]).toEqual([{ roughness: 0.7 }, 0.7]);
    expect(t.out.dragged.size).toBe(0);
    t.file(0.2);
    expect(t.out.live[ROUGH]).toBe(0.2);
  });

  it('Esc gives back what the first one saved', async () => {
    const t = await twice();
    cancelDocDrag(t.s);
    expect(t.out.live[ROUGH]).toBe(0.5);
    expect(t.out.dragged.size).toBe(0);
  });

  it('the four numbers of a vec4', async () => {
    const t = await setup();
    t.drag('tint', [0, 0, 0, 0]);
    expect(t.out.dragged.size).toBe(4);
    expect(await endDocDrag(t.s)).toBe(true);
    expect(t.out.dragged.size).toBe(0);
  });
});

it('C6: a refused edit of a vec4 comes back whole with another material selected', async () => {
  const t = await setup();
  t.out.refuse = 'the file changed on disk';
  t.drag('tint', [0, 0.1, 0.2, 0.3]);
  const end = endDocDrag(t.s);
  selectMaterial(t.selection, 'veil');
  expect(await end).toBe(false);
  await later();
  const tint = ['x', 'y', 'z', 'w'].map((a) => t.out.live[`material.wash.tint_${a}`]);
  expect(tint).toEqual([1, 1, 1, 1]);
  setSelection(t.selection, []);
});

// (the menu itself, a float and saving: material-editor.test.tsx, S8)
it('back to the file`s value: all four numbers of a vec4, shown before the next tick', async () => {
  const t = await setup();
  for (const a of ['x', 'y', 'z', 'w']) t.out.live[`material.wash.tint_${a}`] = 0.5;
  t.tick();
  const shown = () => liveMaterialValue(t.live, 'wash', { name: 'tint', vec4: true });
  expect(shown()).toEqual([0.5, 0.5, 0.5, 0.5]);
  backToFileValue(t.s, 'tint', [1, 1, 1, 1]);
  expect(t.out.sent.map((w) => w.value)).toEqual([1, 1, 1, 1]);
  expect(shown()).toEqual([1, 1, 1, 1]);
  t.tick();
  expect(shown()).toEqual([1, 1, 1, 1]);
  expect(t.out.labels).toEqual([]);
});

describe('S9: a vec4 `tint` and a float `tint_x`', () => {
  it('the row whose live id is the other one`s shows the file and writes nothing live', async () => {
    const t = await setup([TINT, TINT_X]);
    t.out.live['material.wash.tint_x'] = 0.5; // the first number of `tint`
    t.out.held = ['material.wash.tint_x'];
    t.tick();
    const row = (name: string, param: unknown) =>
      rowView(t.s.state, t.live, { name, label: name, field: 'param', param: param as never });
    expect(row('tint_x', { type: 'float' })).toMatchObject({
      ...{ shown: 9, file: 9, differs: false, driven: false },
    });
    expect(row('tint', { type: 'vec4' })).toMatchObject({ shown: [0.5, 1, 1, 1], driven: true });
    t.drag('tint_x', 4);
    expect(t.out.sent).toEqual([]);
    cancelDocDrag(t.s);
    expect(t.out.sent).toEqual([]);
    t.drag('tint', [0, 0, 0, 0]);
    expect(t.out.sent).toHaveLength(4);
  });

  it('declared the other way round, the float has it and the vec4 writes its other numbers', async () => {
    const t = await setup([TINT_X, TINT]);
    t.drag('tint_x', 4);
    expect(t.out.sent).toEqual([{ id: 'material.wash.tint_x', value: 4 }]);
    cancelDocDrag(t.s);
    t.out.sent.length = 0;
    t.drag('tint', [0, 0, 0, 0]);
    expect(t.out.sent.map((w) => w.id)).toEqual(
      ['y', 'z', 'w'].map((a) => `material.wash.tint_${a}`),
    );
  });
});
