import { describe, expect, it, vi } from 'vitest';
import type {
  ExportReport,
  ExportRunAnswer,
  ExportWindowInfo,
} from '../../../shared/export/report';
import type { ChooseStart } from '../../../shared/folder-browse';
import { createCommandRegistry } from '../commands/registry';
import { gatherExportInfo, registerExportCommands, runExportCommand } from './export-commands';

const info: ExportWindowInfo = {
  scene: 'main',
  shaders: { table: {}, problems: [] },
  settings: { resolution: '1080p', stage3: true, compiling: 0, functions: [], effects: [] },
};

const report = (over: Partial<ExportReport> = {}): ExportReport => ({
  ok: true,
  profile: 'webgpu-player',
  scene: 'main',
  problems: {
    scene: [],
    missing: [],
    refused: [],
    shaders: [],
    scripts: [],
    player: [],
    folder: null,
  },
  fit: [
    {
      element: 'entity "Cam"',
      degrade: 'runs-without-input',
      message: 'entity Cam: no iPhone input',
    },
  ],
  warnings: ['sources are public'],
  notes: [],
  size: {
    files: 12,
    bytes: 3 * 1024 * 1024,
    playerBytes: 0,
    audioBytes: 0,
    textureBytes: 0,
    dataBytes: 0,
  },
  written: { dir: '/out', files: 12 },
  ...over,
});

describe('gatherExportInfo', () => {
  const deps = {
    sceneName: () => 'main' as string | null,
    flush: async () => true,
    shaders: async () => info.shaders,
    settings: async () => info.settings,
  };
  it('flushes, then asks the output', async () => {
    const order: string[] = [];
    const r = await gatherExportInfo({
      ...deps,
      flush: async () => (order.push('flush'), true),
      shaders: async () => (order.push('shaders'), info.shaders),
    });
    expect(r).toEqual(info);
    expect(order).toEqual(['flush', 'shaders']);
  });
  it('acquires the Stage 3 view after the flush and before asking the output (F6-11)', async () => {
    const order: string[] = [];
    await gatherExportInfo({
      ...deps,
      flush: async () => (order.push('flush'), true),
      acquire: async () => void order.push('acquire'),
      shaders: async () => (order.push('shaders'), info.shaders),
    });
    expect(order).toEqual(['flush', 'acquire', 'shaders']);
  });
  it('refuses without a scene or when the save failed', async () => {
    await expect(gatherExportInfo({ ...deps, sceneName: () => null })).rejects.toThrow(/no scene/);
    await expect(gatherExportInfo({ ...deps, flush: async () => false })).rejects.toThrow(
      /could not be saved/,
    );
  });
});

describe('export.webPlayer', () => {
  const setup = (answer: ExportRunAnswer) => {
    const lines: string[] = [];
    // the confirm step's check (write: false) answers the same report, not yet written
    const run = vi.fn(async (_i: ExportWindowInfo, opts?: { write?: boolean }) =>
      opts?.write === false && answer.status === 'done'
        ? { status: 'done' as const, report: { ...answer.report, written: null } }
        : answer,
    );
    const confirmChoice = vi.fn(async (path: string) => ({ ok: true as const, path }));
    /** What main can ask the page (null: nothing answers). */
    const main: { ask: (() => Promise<unknown>) | null } = { ask: null };
    const state: { start: ChooseStart; picked: string | null } = {
      start: { mode: 'picker', start: '/home', places: [] },
      picked: '/out',
    };
    const pickFolder = vi.fn(
      async (_s: string, _p: unknown, confirm: (p: string) => Promise<unknown>) => {
        if (state.picked !== null) await confirm(state.picked);
        return state.picked;
      },
    );
    const deps = {
      pickFolder,
      gather: vi.fn<(lease: string) => Promise<ExportWindowInfo>>(async () => info),
      release: vi.fn<(lease: string) => Promise<void>>(async () => undefined),
      confirm: vi.fn<(r: ExportReport) => Promise<boolean>>(async () => true),
      shadersNow: vi.fn(async () => info.shaders),
      api: () => ({
        choose: async () => state.start,
        confirmChoice,
        run,
        onShadersNow: (get: () => Promise<unknown>) => {
          main.ask = get;
          return () => (main.ask = null);
        },
      }),
      log: (level: string, message: string) => void lines.push(`${level}: ${message}`),
    };
    return { lines, run, deps, state, main, pickFolder, confirmChoice };
  };

  it('closes the Stage 3 view again after the export, also when it failed (F6-11)', async () => {
    const s = setup({ status: 'done', report: report() });
    await runExportCommand(s.deps);
    expect(s.deps.release).toHaveBeenCalledTimes(1);
    // the lease it gathered under is the one it gives back (F6-R2)
    expect(s.deps.release.mock.calls[0]![0]).toBe(s.deps.gather.mock.calls[0]![0]);
    s.run.mockResolvedValueOnce({ status: 'done', report: report({ written: null }) });
    s.run.mockRejectedValueOnce(new Error('disk full'));
    await expect(runExportCommand(s.deps)).rejects.toThrow('disk full');
    expect(s.deps.release).toHaveBeenCalledTimes(2);
  });

  it('writes the report to the Console: the outcome first, then warnings', async () => {
    const s = setup({ status: 'done', report: report() });
    expect(await runExportCommand(s.deps)).toMatchObject({ status: 'done' });
    expect(s.run).toHaveBeenLastCalledWith(info);
    expect(s.lines).toEqual([
      'info: Exported scene "main" for the web player: 12 files, 3.0 MB -> /out. Serve the folder over http(s).',
      'warn: Export: entity Cam: no iPhone input',
      'warn: Export: sources are public',
    ]);
  });

  it('a stopped export lists every problem as an error line', async () => {
    const stoppedReport = report({
      ok: false,
      written: null,
      fit: [],
      warnings: [],
      problems: {
        scene: [],
        missing: [
          {
            element: 'timeline "a"',
            path: 'audio/a.wav',
            message: 'file not found in the project',
          },
        ],
        refused: [],
        shaders: [{ element: 'function post.grade', message: 'differs' }],
        scripts: [],
        player: [],
        folder: 'the export folder is inside the project',
      },
    });
    const s = setup({ status: 'done', report: stoppedReport });
    await runExportCommand(s.deps);
    expect(s.lines).toEqual([
      'error: Web player export of scene "main" stopped: 3 problem(s).',
      'error: Export: timeline "a": audio/a.wav: file not found in the project',
      'error: Export: function post.grade: differs',
      'error: Export: the export folder is inside the project',
    ]);
  });

  it('the folder comes from the in-app browser, confirmed by main, before anything is gathered', async () => {
    const s = setup({ status: 'done', report: report() });
    await runExportCommand(s.deps);
    expect(s.pickFolder).toHaveBeenCalledWith('/home', [], expect.any(Function));
    expect(s.confirmChoice).toHaveBeenCalledWith('/out');
    // cancelled in the browser: nothing is gathered or written, nothing is said
    const c = setup({ status: 'done', report: report() });
    c.state.picked = null;
    const gather = vi.fn(async () => info);
    expect(await runExportCommand({ ...c.deps, gather })).toEqual({ status: 'cancelled' });
    expect(gather).not.toHaveBeenCalled();
    expect(c.deps.release).not.toHaveBeenCalled(); // it held nothing
    expect(c.run).not.toHaveBeenCalled();
    expect(c.lines).toEqual([]);
  });

  it('an e2e build answers the folder without the browser; a failure is one error line', async () => {
    const h = setup({ status: 'done', report: report() });
    h.state.start = { mode: 'hook', path: '/out' };
    await runExportCommand(h.deps);
    expect(h.pickFolder).not.toHaveBeenCalled();
    expect(h.run).toHaveBeenLastCalledWith(info);
    const f = setup({ status: 'cancelled' });
    await expect(
      runExportCommand({
        ...f.deps,
        gather: async () => Promise.reject(new Error('no scene is open yet')),
      }),
    ).rejects.toThrow();
    expect(f.lines).toEqual(['error: Web player export failed: no scene is open yet']);
  });

  it('is a registered command with the dialog effect; its result is the answer', async () => {
    const s = setup({ status: 'cancelled' });
    s.state.picked = null;
    const reg = createCommandRegistry();
    registerExportCommands(reg, s.deps);
    const cmd = reg.commands.get('export.webPlayer')!;
    expect(cmd.effects).toEqual(['dialog']);
    expect(await cmd.run()).toEqual({ status: 'cancelled' });
    // the API names the folder itself: the command never opens the browser for it
    expect(() => cmd.run(undefined, 'api')).toThrow(/export\.run \{dir\}/);
    expect(s.pickFolder).toHaveBeenCalledTimes(1);
  });

  it('spec-4: the report is shown in the confirm step before anything is written', async () => {
    const s = setup({ status: 'done', report: report() });
    const order: string[] = [];
    s.run.mockImplementation(async (_i, opts) => {
      order.push(opts?.write === false ? 'check' : 'write');
      return { status: 'done', report: report(opts?.write === false ? { written: null } : {}) };
    });
    s.deps.confirm.mockImplementation(async (r) => {
      order.push(`confirm ${r.fit.length} fit`);
      return true;
    });
    await runExportCommand(s.deps);
    expect(order).toEqual(['check', 'confirm 1 fit', 'write']);
    // gathered again for the write (the dialog may have stayed open while the user edited)
    expect(s.deps.gather).toHaveBeenCalledTimes(2);
  });

  it('MD1: while main writes, it can ask for the shader table of that moment; not after', async () => {
    const s = setup({ status: 'done', report: report() });
    const moved = { table: {}, problems: [{ message: 'moved' }] };
    s.deps.shadersNow.mockResolvedValue(moved as never);
    let asked: unknown;
    s.run.mockImplementation(async (_i, opts) => {
      if (opts?.write !== false) asked = await s.main.ask!();
      return { status: 'done', report: report() };
    });
    await runExportCommand(s.deps);
    expect(asked).toBe(moved);
    expect(s.main.ask).toBeNull();
    s.run.mockImplementation(async (_i, opts) => {
      if (opts?.write !== false) throw new Error('disk full');
      return { status: 'done', report: report() };
    });
    await expect(runExportCommand(s.deps)).rejects.toThrow('disk full');
    expect(s.main.ask).toBeNull();
  });

  it('spec-4: Cancel in the confirm step writes nothing; a stopping report is logged, not written', async () => {
    const s = setup({ status: 'done', report: report() });
    s.deps.confirm.mockResolvedValue(false);
    expect(await runExportCommand(s.deps)).toEqual({ status: 'cancelled' });
    expect(s.run).toHaveBeenCalledTimes(1);
    expect(s.deps.release).toHaveBeenCalledTimes(1);
    const stop = setup({
      status: 'done',
      report: report({
        ok: false,
        written: null,
        problems: { ...report().problems, folder: 'bad' },
      }),
    });
    stop.deps.confirm.mockResolvedValue(false);
    expect(await runExportCommand(stop.deps)).toMatchObject({ status: 'done' });
    expect(stop.run).toHaveBeenCalledTimes(1);
    expect(stop.lines).toContain('error: Export: bad');
  });
});
