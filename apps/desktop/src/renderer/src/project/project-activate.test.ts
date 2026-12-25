import { describe, expect, it, vi } from 'vitest';
import { activateProjectItem, createActivateGuard, type ActivateDeps } from './project-activate';
import type { ProjectItem } from './project-model';

const item = (p: Partial<ProjectItem>): ProjectItem => ({
  path: 'x',
  name: 'x',
  folder: '',
  kind: 'other',
  inert: true,
  ...p,
});

function deps(over: Partial<ActivateDeps> = {}) {
  const log: string[] = [];
  const d: ActivateDeps = {
    openFolder: (p) => void log.push(`folder ${p}`),
    showFunction: (id) => void log.push(`show ${id}`),
    showMaterial: (id) => void log.push(`material ${id}`),
    showPost: (id) => void log.push(`post ${id}`),
    applyLut: (p) => (log.push(`lut ${p}`), null),
    openScene: async (p) => (log.push(`open ${p}`), { ok: true, name: p }),
    play: async (f) => void log.push(`play ${f}`),
    error: (m) => void (m !== null && log.push(`error ${m}`)),
    status: (m) => void (m !== null && log.push(`status ${m}`)),
    ...over,
  };
  return { d, log };
}

describe('activateProjectItem (PB04 + PF03)', () => {
  it('F2: a shader shows its function (the panel brings the Code tab forward there)', async () => {
    const { d, log } = deps();
    await activateProjectItem(
      createActivateGuard(),
      item({ kind: 'shader', functionId: 'f1', inert: false }),
      d,
    );
    expect(log).toEqual(['show f1']);
  });

  it('M3c: a material file is shown in the Inspector', async () => {
    const { d, log } = deps();
    await activateProjectItem(createActivateGuard(), item({ inert: false, materialId: 'm' }), d);
    expect(log).toEqual(['material m']);
  });

  it('F6: an inert item says why (status line), nothing else happens', async () => {
    const { d, log } = deps();
    await activateProjectItem(
      createActivateGuard(),
      item({ name: 'a.png', kind: 'image', reason: 'images are listed only' }),
      d,
    );
    expect(log).toEqual(['status a.png: images are listed only']);
  });

  it('C6: a LUT the volume already uses adds nothing and says nothing; a refusal is shown', async () => {
    const same = deps({ applyLut: () => 'same' });
    await activateProjectItem(
      createActivateGuard(),
      item({ kind: 'lut', lutPath: 'l/a.cube' }),
      same.d,
    );
    expect(same.log).toEqual([]);
    const no = deps({ applyLut: () => ({ reason: 'no Post Process' }) });
    await activateProjectItem(
      createActivateGuard(),
      item({ name: 'a.cube', kind: 'lut', lutPath: 'l/a.cube' }),
      no.d,
    );
    expect(no.log).toEqual(['error a.cube: no Post Process']);
  });

  it('C6: a quiet scene open result (a repeat, or another open running) is not shown', async () => {
    const quiet = deps({ openScene: async () => ({ ok: false, reason: 'busy', quiet: true }) });
    const it1 = item({ name: 'b', kind: 'scene', scenePath: 'scenes/b.scene.json', inert: false });
    await activateProjectItem(createActivateGuard(), it1, quiet.d);
    expect(quiet.log).toEqual([]);
    const loud = deps({ openScene: async () => ({ ok: false, reason: 'missing' }) });
    await activateProjectItem(createActivateGuard(), it1, loud.d);
    expect(loud.log).toEqual(['error b: missing']);
  });

  it('C6: a second activation of a recording while its play is in flight does not play twice', async () => {
    let release!: () => void;
    const play = vi.fn(() => new Promise<void>((r) => (release = r)));
    const { d, log } = deps({ play });
    const guard = createActivateGuard();
    const rec = item({ kind: 'recording', recordingFile: 'take.rrclip', inert: false });
    const first = activateProjectItem(guard, rec, d);
    await activateProjectItem(guard, rec, d); // Enter after the double-click
    expect(play).toHaveBeenCalledTimes(1);
    release();
    await first;
    expect(log).toEqual(['status Playing take.rrclip']);
    // finished: a later activation plays again
    const again = activateProjectItem(guard, rec, d);
    release();
    await again;
    expect(play).toHaveBeenCalledTimes(2);
  });

  it('a failed play is shown and frees the guard', async () => {
    const { d, log } = deps({ play: async () => Promise.reject(new Error('gone')) });
    const guard = createActivateGuard();
    const rec = item({ kind: 'recording', recordingFile: 't.rrclip', inert: false });
    await activateProjectItem(guard, rec, d);
    expect(log).toEqual(['error play t.rrclip failed: gone']);
    expect(guard.inFlight.size).toBe(0);
    const none = deps({ play: null });
    await activateProjectItem(guard, rec, none.d);
    expect(none.log).toEqual(['error capture is not available in this window']);
  });
});
