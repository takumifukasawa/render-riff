import { describe, expect, it, vi } from 'vitest';
import { prepareProjectSwitch, runProjectFlow, type SwitchPrepDeps } from './switch-flow';

const prep = (over: Partial<SwitchPrepDeps> = {}) => {
  const calls: string[] = [];
  const deps: SwitchPrepDeps = {
    playing: () => false,
    stop: () => calls.push('stop'),
    flushScene: () => {
      calls.push('flush');
      return Promise.resolve(true);
    },
    unsavedCode: () => [],
    confirm: (m) => {
      calls.push(`confirm:${m.slice(0, 12)}`);
      return true;
    },
    ...over,
  };
  return { deps, calls };
};

describe('prepareProjectSwitch (PJ02)', () => {
  it('flushes the scene without a question when everything saves', async () => {
    const { deps, calls } = prep();
    expect(await prepareProjectSwitch(deps)).toBe(true);
    expect(calls).toEqual(['flush']);
  });

  it('stops Play first, then flushes (the authored scene is what is saved)', async () => {
    const { deps, calls } = prep({ playing: () => true });
    expect(await prepareProjectSwitch(deps)).toBe(true);
    expect(calls).toEqual(['stop', 'flush']);
  });

  it('asks only when the scene cannot be saved; no = stay', async () => {
    const { deps, calls } = prep({
      flushScene: () => Promise.resolve(false),
      confirm: () => false,
    });
    expect(await prepareProjectSwitch(deps)).toBe(false);
    expect(calls).toEqual([]);
    const thrown = prep({ flushScene: () => Promise.reject(new Error('disk')) });
    expect(await prepareProjectSwitch(thrown.deps)).toBe(true); // confirm says yes
    expect(thrown.calls).toEqual(['confirm:The scene co']);
  });

  it('asks about shader text that was never saved to its file', async () => {
    const yes = prep({ unsavedCode: () => ['free-particles'] });
    expect(await prepareProjectSwitch(yes.deps)).toBe(true);
    expect(yes.calls).toEqual(['flush', 'confirm:Unsaved shad']);
    const no = prep({ unsavedCode: () => ['a'], confirm: () => false });
    expect(await prepareProjectSwitch(no.deps)).toBe(false);
  });
});

describe('runProjectFlow (PJ02)', () => {
  const make = (
    chosen: string | null,
    ok = true,
    answer: 'cancel' | { import: boolean } = { import: false },
  ) => {
    const api = {
      choose: vi.fn().mockResolvedValue(chosen),
      chooseImport: vi.fn().mockResolvedValue(answer),
      switchTo: vi.fn().mockResolvedValue(undefined),
    };
    const prepare = vi.fn().mockResolvedValue(ok);
    const onError = vi.fn();
    return { api, prepare, onError, deps: { api, prepare, onError } };
  };

  it('New: dialog, prepare, then create + switch', async () => {
    const m = make('/x/New');
    await runProjectFlow(m.deps, { command: 'project.new' });
    expect(m.api.choose).toHaveBeenCalledWith('new');
    expect(m.api.switchTo).toHaveBeenCalledWith({ kind: 'new', path: '/x/New', importWork: false });
  });

  it('New (PJ04): the import answer is passed on; cancelling it changes nothing', async () => {
    const yes = make('/x/New', true, { import: true });
    await runProjectFlow(yes.deps, { command: 'project.new' });
    expect(yes.api.switchTo).toHaveBeenCalledWith({
      kind: 'new',
      path: '/x/New',
      importWork: true,
    });
    const no = make('/x/New', true, 'cancel');
    await runProjectFlow(no.deps, { command: 'project.new' });
    expect(no.prepare).not.toHaveBeenCalled(); // Play keeps running
    expect(no.api.switchTo).not.toHaveBeenCalled();
    const open = make('/x/Open');
    await runProjectFlow(open.deps, { command: 'project.open' });
    expect(open.api.chooseImport).not.toHaveBeenCalled(); // only New asks
  });

  it('Open: a cancelled dialog changes nothing (Play is not stopped)', async () => {
    const m = make(null);
    await runProjectFlow(m.deps, { command: 'project.open' });
    expect(m.prepare).not.toHaveBeenCalled();
    expect(m.api.switchTo).not.toHaveBeenCalled();
  });

  it('Open Recent: no dialog; a refused preparation does not switch', async () => {
    const m = make(null, false);
    await runProjectFlow(m.deps, { command: 'project.openRecent', path: '/p/a' });
    expect(m.api.choose).not.toHaveBeenCalled();
    expect(m.api.switchTo).not.toHaveBeenCalled();
    const ok = make(null);
    await runProjectFlow(ok.deps, { command: 'project.openRecent', path: '/p/a' });
    expect(ok.api.switchTo).toHaveBeenCalledWith({ kind: 'open', path: '/p/a' });
  });

  it('the sample project switches without a path; an error is reported, not thrown', async () => {
    const m = make(null);
    await runProjectFlow(m.deps, { command: 'project.sample' });
    expect(m.api.switchTo).toHaveBeenCalledWith({ kind: 'sample' });
    m.api.switchTo.mockRejectedValue(new Error('folder is not empty'));
    await runProjectFlow(m.deps, { command: 'project.sample' });
    expect(m.onError).toHaveBeenCalledWith('folder is not empty');
  });
});
