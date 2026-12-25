import { describe, expect, it } from 'vitest';
import { applySceneOps, defaultScene, vfxInstancesOf } from '@render-riff/scene';
import { effectIdOfFile } from '@render-riff/vfx';
import { effectIdOfPath, effectPath } from './project-effect-refs';
import { renameInEffect, renameRefChanges, renameRefOps } from './project-rename-refs';

describe('effect files in a rename (DA1)', () => {
  it('an id is one packages/vfx loads', () => {
    for (const id of ['a', 'aB_9', 'x'.repeat(32), 'x'.repeat(33), '9a', '_a', 'a-b', 'a b', ''])
      expect(effectIdOfPath(effectPath(id)), id).toBe(effectIdOfFile(`${id}.vfx.json`));
    expect(effectIdOfPath('vfx/sub/a.vfx.json')).toBeNull();
    expect(effectIdOfPath('fx/a.vfx.json')).toBeNull();
  });

  it('the entities that run the effect follow; their ids and the free particles stay', () => {
    const scene = defaultScene();
    const before = vfxInstancesOf(scene, { freeParticles: true });
    const item = { from: 'vfx/voxels.vfx.json', to: 'vfx/boxes.vfx.json' };
    const { changes, problem } = renameRefChanges(scene, item);
    expect(problem).toBeNull();
    const next = applySceneOps(scene, renameRefOps(changes)).scene;
    expect(vfxInstancesOf(next, { freeParticles: true })).toEqual(
      before.map((i) => (i.effect === 'voxels' ? { ...i, effect: 'boxes' } : i)),
    );
    expect(renameRefChanges(scene, { from: 'vfx', to: 'fx' }).problem).toMatch(/uses vfx\//);
  });

  it('only the renamed file gets the id', () => {
    const item = { from: 'vfx/a.vfx.json', to: 'vfx/b.vfx.json' };
    expect(renameInEffect('vfx/a.vfx.json', { id: 'a', x: 1 }, item)).toMatchObject({
      doc: { id: 'b', x: 1 },
      count: 1,
    });
    expect(renameInEffect('vfx/c.vfx.json', { id: 'c' }, item)).toMatchObject({ count: 0 });
    expect(renameInEffect('vfx/a.vfx.json', [], item).problem).toMatch(/correct it first/);
  });
});
