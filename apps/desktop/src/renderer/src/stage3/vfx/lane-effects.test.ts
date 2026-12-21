// G0d: the output side reads `vfx/<id>.vfx.json` for every lane of the lane config, copying the
// built-in into the project when the file is missing (the sketch load's fallback, written only on
// ENOENT: main/sketch-files.test.ts), and hands a valid definition to the running layer.
import { BUILTIN_EFFECTS, builtinEffectFile, type EffectDef } from '@render-riff/vfx';
import { describe, expect, it, vi } from 'vitest';
import { editorLaneEffects } from '../../../../shared/lane-config';
import { effectDiffersFromBuiltin, loadLaneEffectFiles } from './lane-effects';

/** A fake project folder behind the sketch load: a missing file is created from the fallback. */
function fakeProject(initial: Record<string, string> = {}) {
  const disk = new Map(Object.entries(initial));
  const load = vi.fn(async (name: string, file?: string, fallback?: string) => {
    const key = `${name}/${file}`;
    if (!disk.has(key)) {
      if (fallback === undefined) throw new Error('ENOENT');
      disk.set(key, fallback);
    }
    return disk.get(key)!;
  });
  return { disk, load };
}

describe('loadLaneEffectFiles', () => {
  it('first use copies each lane effect into vfx/ once; an existing file is kept', async () => {
    const edited = JSON.parse(builtinEffectFile('trails')!.text) as EffectDef;
    edited.capacity = 512;
    const p = fakeProject({ 'vfx/trails.vfx.json': JSON.stringify(edited) });
    const seeded: [string, EffectDef][] = [];
    const warn = vi.fn();
    await loadLaneEffectFiles(
      p.load,
      editorLaneEffects(),
      (id, def) => seeded.push([id, def]),
      warn,
    );
    expect(p.load.mock.calls.map((c) => [c[0], c[1], c[2]])).toEqual(
      editorLaneEffects().lanes.map((l) => [
        'vfx',
        `${l.effect}.vfx.json`,
        builtinEffectFile(l.effect)!.text,
      ]),
    );
    expect([...p.disk.keys()].sort()).toEqual(
      editorLaneEffects()
        .lanes.map((l) => `vfx/${l.effect}.vfx.json`)
        .sort(),
    );
    expect(p.disk.get('vfx/trails.vfx.json')).toBe(JSON.stringify(edited));
    expect(seeded.map(([id]) => id)).toEqual(editorLaneEffects().lanes.map((l) => l.effect));
    expect(seeded.find(([id]) => id === 'trails')![1].capacity).toBe(512);
    expect(warn).not.toHaveBeenCalled();

    // a second open reads the copies: nothing is written again
    const before = new Map(p.disk);
    await loadLaneEffectFiles(p.load, editorLaneEffects(), () => {}, warn);
    expect(p.disk).toEqual(before);
  });

  it('a broken file is reported with its file name and module id; the lane keeps the built-in', async () => {
    const bad = JSON.parse(builtinEffectFile('pointcloud')!.text) as EffectDef;
    bad.update[0]!.module = 'NoSuchModule';
    const p = fakeProject({ 'vfx/pointcloud.vfx.json': JSON.stringify(bad) });
    const seeded: string[] = [];
    const warn = vi.fn();
    await loadLaneEffectFiles(p.load, editorLaneEffects(), (id) => seeded.push(id), warn);
    expect(seeded).not.toContain('pointcloud');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]![0])).toMatch(
      /vfx\/pointcloud\.vfx\.json: update\.age[.:].*NoSuchModule/,
    );
  });
});

describe('effectDiffersFromBuiltin', () => {
  it('an untouched copy does not differ (the lane already runs it); an edit or a user effect does', () => {
    for (const id of BUILTIN_EFFECTS.keys())
      expect(effectDiffersFromBuiltin(JSON.parse(builtinEffectFile(id)!.text)), id).toBe(false);
    const pc = BUILTIN_EFFECTS.get('pointcloud')!;
    expect(effectDiffersFromBuiltin({ ...pc, userUpdate: { source: '// mine' } })).toBe(false);
    expect(effectDiffersFromBuiltin({ ...pc, capacity: 4096 })).toBe(true);
    expect(effectDiffersFromBuiltin({ ...pc, id: 'mySparks' })).toBe(true);
  });
});
