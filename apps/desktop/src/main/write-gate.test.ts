import { describe, expect, it, vi } from 'vitest';
import { LATE_SAVE_MS, allPaths, createWriteGate, holdWrites, runWrite } from './write-gate';

/** SV1: a save sent after a rename ended, by a window that has not handled the answer yet. */
async function renamed(files: Set<string>) {
  const gate = createWriteGate((p) => files.has(p));
  await holdWrites(gate, allPaths, async (changed) => {
    files.delete('sdf/a.glsl');
    files.add('sdf/b.glsl');
    changed({ kind: 'renamed', item: { from: 'sdf/a.glsl', to: 'sdf/b.glsl' } });
  });
  return gate;
}
const target = (gate: Awaited<ReturnType<typeof renamed>>, path: string, follow?: boolean) =>
  runWrite(gate, path, async (t) => t, follow);

describe('a save under a name renamed a moment ago (SV1)', () => {
  it('goes to the new name', async () => {
    expect(await target(await renamed(new Set()), 'sdf/a.glsl')).toEqual({
      path: 'sdf/b.glsl',
      renamed: { from: 'sdf/a.glsl', to: 'sdf/b.glsl' },
    });
  });

  it('keeps its name when a file has it again, for a new file, another path, and later on', async () => {
    const files = new Set<string>();
    const gate = await renamed(files);
    const same = (path: string) => ({ path, renamed: null });
    expect(await target(gate, 'sdf/a.glsl', false)).toEqual(same('sdf/a.glsl'));
    expect(await target(gate, 'sdf/b.glsl')).toEqual(same('sdf/b.glsl'));
    files.add('sdf/a.glsl');
    expect(await target(gate, 'sdf/a.glsl')).toEqual(same('sdf/a.glsl'));
    files.delete('sdf/a.glsl');
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + LATE_SAVE_MS + 1);
    expect(await target(gate, 'sdf/a.glsl')).toEqual(same('sdf/a.glsl'));
    clock.mockRestore();
  });
});
