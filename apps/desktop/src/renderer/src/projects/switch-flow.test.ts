import { describe, expect, it, vi } from 'vitest';
import {
  createProjectFlowGuard,
  ipcErrorText,
  prepareProjectSwitch,
  runProjectFlow,
  type SwitchPrepDeps,
} from './switch-flow';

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
    recording: () => false,
    stopRecording: () => {
      calls.push('stop-recording');
      return Promise.resolve();
    },
    ask: (m) => {
      calls.push(`ask:${m.slice(0, 12)}`);
      return Promise.resolve(true);
    },
    ...over,
  };
  return { deps, calls };
};

describe('prepareProjectSwitch (PJ02)', () => {
  it('flushes the scene without a question when everything saves (PF04: once more at the end)', async () => {
    const { deps, calls } = prep();
    expect(await prepareProjectSwitch(deps)).toBe(true);
    expect(calls).toEqual(['flush', 'flush']);
  });

  it('stops Play first, then flushes (the authored scene is what is saved)', async () => {
    const { deps, calls } = prep({ playing: () => true });
    expect(await prepareProjectSwitch(deps)).toBe(true);
    expect(calls).toEqual(['stop', 'flush', 'flush']);
  });

  it('asks only when the scene cannot be saved; no = stay', async () => {
    const { deps, calls } = prep({
      flushScene: () => Promise.resolve(false),
      ask: () => Promise.resolve(false),
    });
    expect(await prepareProjectSwitch(deps)).toBe(false);
    expect(calls).toEqual([]);
    // a yes is asked once: the last flush failing again does not ask a second time
    const thrown = prep({ flushScene: () => Promise.reject(new Error('disk')) });
    expect(await prepareProjectSwitch(thrown.deps)).toBe(true); // the question says yes
    expect(thrown.calls).toEqual(['ask:The scene co']);
  });

  it('PF04: the last flush failing after a good first one asks (no = stay)', async () => {
    let n = 0;
    const { deps, calls } = prep({
      flushScene: () => Promise.resolve(n++ === 0),
      ask: (m) => {
        calls.push(`ask:${m.slice(0, 12)}`);
        return Promise.resolve(false);
      },
    });
    expect(await prepareProjectSwitch(deps)).toBe(false);
    expect(calls).toEqual(['ask:The scene co']);
  });

  it('asks about shader text that was never saved to its file', async () => {
    const yes = prep({ unsavedCode: () => ['free-particles'] });
    expect(await prepareProjectSwitch(yes.deps)).toBe(true);
    expect(yes.calls).toEqual(['flush', 'ask:Unsaved shad', 'flush']);
    const no = prep({ unsavedCode: () => ['a'], ask: () => Promise.resolve(false) });
    expect(await prepareProjectSwitch(no.deps)).toBe(false);
  });
});

describe('prepareProjectSwitch: an active recording (RV01, review try-out F3)', () => {
  it('asks first; yes = stop and finalize the recording before Play stops and the scene flushes', async () => {
    const { deps, calls } = prep({ recording: () => true, playing: () => true });
    expect(await prepareProjectSwitch(deps)).toBe(true);
    expect(calls).toEqual(['ask:A recording ', 'stop-recording', 'stop', 'flush', 'flush']);
  });

  it('no = stay: nothing is stopped', async () => {
    const { deps, calls } = prep({
      recording: () => true,
      playing: () => true,
      ask: () => Promise.resolve(false),
    });
    expect(await prepareProjectSwitch(deps)).toBe(false);
    expect(calls).toEqual([]);
  });

  it('a failed stop still switches (main finalizes on quit), never hangs the flow', async () => {
    const { deps, calls } = prep({
      recording: () => true,
      stopRecording: () => Promise.reject(new Error('utility gone')),
    });
    expect(await prepareProjectSwitch(deps)).toBe(true);
    expect(calls).toEqual(['ask:A recording ', 'flush', 'flush']);
  });
});

describe('runProjectFlow (PJ02)', () => {
  const make = (
    chosen: string | null,
    ok = true,
    answer: 'cancel' | { import: boolean } = { import: false },
  ) => {
    const api = {
      choose: vi.fn().mockResolvedValue({ mode: 'picker', start: '/work/me', places: [] }),
      confirmChoice: vi.fn(),
      chooseImport: vi.fn().mockResolvedValue({
        mode: 'ask',
        summary: { total: 1, folders: [{ folder: '.', count: 1 }] },
      }),
      switchTo: vi.fn().mockResolvedValue(undefined),
    };
    const ui = {
      pickFolder: vi.fn().mockResolvedValue(chosen),
      askImport: vi.fn().mockResolvedValue(answer),
    };
    const prepare = vi.fn().mockResolvedValue(ok);
    const onError = vi.fn();
    const guard = createProjectFlowGuard();
    return { api, ui, prepare, onError, guard, deps: { api, ui, prepare, onError, guard } };
  };

  it('New: dialog, prepare, then create + switch', async () => {
    const m = make('/x/New');
    await runProjectFlow(m.deps, { command: 'project.new' });
    expect(m.api.choose).toHaveBeenCalledWith('new');
    expect(m.ui.pickFolder).toHaveBeenCalledWith('new', '/work/me', [], expect.any(Function));
    expect(m.api.switchTo).toHaveBeenCalledWith({ kind: 'new', path: '/x/New', importWork: false });
  });

  it('R704: onProceed fires after the dialog and prepare, right before switchTo; never on cancel', async () => {
    const order: string[] = [];
    const m = make('/x/Open');
    m.prepare.mockImplementation(() => {
      order.push('prepare');
      return Promise.resolve(true);
    });
    m.api.switchTo.mockImplementation(() => {
      order.push('switch');
      return Promise.resolve();
    });
    await runProjectFlow(
      {
        ...m.deps,
        onProceed: () => {
          order.push('proceed');
        },
      },
      { command: 'project.open' },
    );
    expect(order).toEqual(['prepare', 'proceed', 'switch']);
    const cancelled = vi.fn();
    const c = make(null); // the folder browser was cancelled
    await runProjectFlow({ ...c.deps, onProceed: cancelled }, { command: 'project.open' });
    const declined = make('/x/Open', false); // the unsaved-code question was declined
    await runProjectFlow({ ...declined.deps, onProceed: cancelled }, { command: 'project.open' });
    expect(cancelled).not.toHaveBeenCalled();
    expect(c.api.switchTo).not.toHaveBeenCalled();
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

  it('UI04: the browser confirms through main; an e2e hook answer skips the browser and the import dialog', async () => {
    const m = make('/x/New');
    m.api.choose.mockResolvedValueOnce({ mode: 'hook', path: '/hooked/New' });
    m.api.chooseImport.mockResolvedValueOnce({ mode: 'hook', answer: { import: true } });
    await runProjectFlow(m.deps, { command: 'project.new' });
    expect(m.ui.pickFolder).not.toHaveBeenCalled();
    expect(m.ui.askImport).not.toHaveBeenCalled();
    expect(m.api.switchTo).toHaveBeenCalledWith({
      kind: 'new',
      path: '/hooked/New',
      importWork: true,
    });
    // the browser's confirm callback goes to main with this flow's kind
    const n = make('/x/Open');
    await runProjectFlow(n.deps, { command: 'project.open' });
    const confirm = n.ui.pickFolder.mock.calls[0]![3] as (p: string) => unknown;
    await confirm('/x/Open');
    expect(n.api.confirmChoice).toHaveBeenCalledWith('open', '/x/Open');
    // nothing to import: no question at all
    const e = make('/x/New');
    e.api.chooseImport.mockResolvedValueOnce({ mode: 'none' });
    await runProjectFlow(e.deps, { command: 'project.new' });
    expect(e.ui.askImport).not.toHaveBeenCalled();
    expect(e.api.switchTo).toHaveBeenCalledWith({ kind: 'new', path: '/x/New', importWork: false });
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

  it('the sample project switches without a path; an error is reported (and returned), not thrown', async () => {
    const m = make(null);
    m.api.switchTo.mockRejectedValueOnce(new Error('folder is not empty'));
    expect(await runProjectFlow(m.deps, { command: 'project.sample' })).toBe('folder is not empty');
    expect(m.onError).toHaveBeenCalledWith('folder is not empty');
    expect(await runProjectFlow(m.deps, { command: 'project.sample' })).toBeNull();
    expect(m.api.switchTo).toHaveBeenLastCalledWith({ kind: 'sample' });
  });

  it('RV01 (review try-out L4): a second flow while one runs is ignored', async () => {
    const m = make('/x/New');
    let release!: () => void;
    m.ui.pickFolder.mockReturnValueOnce(new Promise<string>((r) => (release = () => r('/x/New'))));
    const first = runProjectFlow(m.deps, { command: 'project.new' });
    expect(await runProjectFlow(m.deps, { command: 'project.open' })).toBeNull();
    expect(m.ui.pickFolder).toHaveBeenCalledTimes(1);
    release();
    await first;
    expect(m.api.switchTo).toHaveBeenCalledTimes(1);
  });

  it('RV01: a cancelled or failed flow frees the guard', async () => {
    const m = make(null);
    await runProjectFlow(m.deps, { command: 'project.open' }); // cancelled
    m.api.switchTo.mockRejectedValueOnce(new Error('nope'));
    await runProjectFlow(m.deps, { command: 'project.sample' }); // failed
    await runProjectFlow(m.deps, { command: 'project.sample' });
    expect(m.api.switchTo).toHaveBeenCalledTimes(2);
  });
});

describe('ipcErrorText (RV01)', () => {
  it('drops the IPC wrapper, keeps a plain message', () => {
    expect(
      ipcErrorText("Error invoking remote method 'project:switch': Error: folder is not empty: /x"),
    ).toBe('folder is not empty: /x');
    expect(ipcErrorText('folder is not empty')).toBe('folder is not empty');
  });
});
