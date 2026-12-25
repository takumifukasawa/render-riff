import { describe, expect, it } from 'vitest';
import type { CaptureStatus } from '../../../shared/capture';
import type { PlacementState } from '../../../shared/output-placement';
import type { EditorDiagnostic } from '../editor/diagnostics';
import type { EngineHud, EventOf, MidiStateEvent } from '../host/protocol';
import type { HostStats } from '../host/render-host';
import { createConsoleLog, linesConsoleLog } from './console-log';
import {
  applyEntry,
  captureEntry,
  diagnosticsEntry,
  lastGoodEntry,
  midiEntries,
  panicEntry,
  placementEntry,
  reseedEntry,
  scriptErrorEntry,
  scriptsStateEntries,
  createReseedWatch,
  RESEED_CONSOLE_MS,
  startConsoleFeeds,
  type ConsoleFeedDeps,
} from './feeds';

const diag = (o: Partial<EditorDiagnostic> = {}): EditorDiagnostic => ({
  path: 'sketches/default/acceleration.glsl',
  stage: 'Validate',
  message: 'undefined nope',
  range: { from: 2, to: 6 },
  ...o,
});

const capture = (o: Partial<CaptureStatus> = {}): CaptureStatus =>
  ({
    state: 'idle',
    target: null,
    link: null,
    endpoint: null,
    lastError: null,
    device: null,
    stats: { fps: 0 },
    ...o,
  }) as CaptureStatus;

const midi = (names: string[], status: MidiStateEvent['status'] = 'ready'): MidiStateEvent => ({
  status,
  devices: names.map((name, i) => ({ id: String(i), name })),
  mapping: [],
  learning: null,
  slots: [],
});

const placement = (o: Partial<PlacementState> = {}): PlacementState => ({
  displays: [],
  settings: { choice: { kind: 'beside' }, alwaysOnTop: false } as PlacementState['settings'],
  target: 'beside',
  displayIndex: null,
  visible: false,
  fellBack: false,
  background: false,
  manual: 'auto' as PlacementState['manual'],
  fullscreen: false,
  ...o,
});

describe('console feed entries (U04)', () => {
  it('compile: an error line with file:line, a line when the errors clear, nothing otherwise', () => {
    const e = diagnosticsEntry('Free particles', [diag(), diag()], 0, 'a\nbcdef');
    expect(e).toEqual({
      level: 'error',
      source: 'compile',
      message: 'Free particles: sketches/default/acceleration.glsl:2 undefined nope (+1 more)',
    });
    expect(diagnosticsEntry('Free particles', [], 2, null)).toEqual({
      level: 'info',
      source: 'compile',
      message: 'Free particles: compiles again, errors cleared',
    });
    expect(diagnosticsEntry('Free particles', [], 0, null)).toBeNull();
  });

  it('apply results: applied and queued are logged; failures come with their diagnostics', () => {
    expect(applyEntry('Lane', 'applied')).toEqual({
      level: 'info',
      source: 'compile',
      message: 'Lane: compiled and applied',
    });
    expect(applyEntry('Lane', 'queued')?.message).toMatch(/not running/);
    expect(applyEntry('Lane', 'stale')).toBeNull();
  });

  it('capture: link changes only (not every fps push)', () => {
    const usb = capture({ state: 'connected', link: 'usb' });
    expect(captureEntry(null, capture())).toBeNull(); // idle at start: nothing happened
    expect(captureEntry(null, usb)).toEqual({
      level: 'info',
      source: 'capture',
      message: 'iPhone connected (USB)',
    });
    expect(
      captureEntry(usb, capture({ state: 'connected', link: 'usb', stats: { fps: 30 } as never })),
    ).toBeNull();
    expect(captureEntry(usb, capture({ lastError: 'link closed' }))).toEqual({
      level: 'error',
      source: 'capture',
      message: 'iPhone disconnected: link closed',
    });
    expect(captureEntry(usb, capture({ state: 'reconnecting', link: 'wifi' }))?.level).toBe('warn');
  });

  it('MIDI: a line per device that came or went, and when MIDI is unavailable', () => {
    expect(midiEntries(null, midi(['Pad']))).toEqual([
      { level: 'info', source: 'midi', message: 'MIDI device connected: Pad' },
    ]);
    expect(midiEntries(midi(['Pad']), midi(['Pad']))).toEqual([]);
    expect(midiEntries(midi(['Pad']), midi(['Knobs'])).map((e) => e.message)).toEqual([
      'MIDI device connected: Knobs',
      'MIDI device disconnected: Pad',
    ]);
    expect(midiEntries(null, midi([], 'unavailable'))).toEqual([
      { level: 'warn', source: 'midi', message: 'MIDI unavailable (Web MIDI refused or missing)' },
    ]);
  });

  it('last good: restoring / restored / skipped notices on change', () => {
    const lg = (state: EngineHud['lastGood']['state'], skipped: string[] = []) => ({
      state,
      skipped,
    });
    expect(lastGoodEntry(null, lg('none'))).toBeNull();
    expect(lastGoodEntry(null, lg('restoring'))?.message).toMatch(/restoring/);
    expect(lastGoodEntry(lg('restoring'), lg('restored'))).toEqual({
      level: 'info',
      source: 'last-good',
      message: 'last good code restored',
    });
    expect(lastGoodEntry(lg('restored'), lg('restored'))).toBeNull();
    expect(lastGoodEntry(null, lg('skipped', ['a', 'b']))).toMatchObject({
      level: 'warn',
      message: expect.stringContaining('a, b'),
    });
  });

  it('output placement: a line when where / how the output is shown changes', () => {
    expect(placementEntry(null, placement())).toEqual({
      level: 'info',
      source: 'output',
      message: 'output: beside the editor, windowed',
    });
    expect(placementEntry(placement(), placement())).toBeNull();
    expect(
      placementEntry(
        placement(),
        placement({ target: 'display', displayIndex: 1, fullscreen: true }),
      )?.message,
    ).toBe('output: on display 2, fullscreen');
    expect(
      placementEntry(
        placement(),
        placement({ settings: { ...placement().settings, alwaysOnTop: true } }),
      )?.message,
    ).toBe('output: beside the editor, windowed, always on top');
  });

  it('panic: on / off lines', () => {
    expect(panicEntry('off', 'off')).toBeNull();
    expect(panicEntry('off', 'blackout')).toEqual({
      level: 'warn',
      source: 'panic',
      message: 'Blackout on: the output goes black (everything keeps running underneath)',
    });
    expect(panicEntry('blackout', 'off')?.message).toBe('panic off: output restored');
    expect(panicEntry('off', 'bypass')?.message).toBe(
      'Safe on: user code and post effects off: the plain scene',
    );
  });

  it('R416: re-seeded particles: one warn line per window, naming the systems that grew', () => {
    const w = createReseedWatch();
    const lanes = (o: Record<string, number | null>) =>
      Object.entries(o).map(([id, reseeded]) => ({ id, reseeded }));
    expect(reseedEntry(w, 0, [], 0)).toBeNull();
    expect(reseedEntry(w, 0, lanes({ trails: 0 }), 100)).toBeNull();
    const e = reseedEntry(w, 3, lanes({ trails: 5 }), 200)!;
    expect(e.level).toBe('warn');
    expect(e.source).toBe('particles');
    expect(e.message).toMatch(/^particles re-seeded \(non-finite\): free particles, trails/);
    // more re-seeds inside the window: no line; after it: one line again
    expect(reseedEntry(w, 9, lanes({ trails: 8 }), 200 + RESEED_CONSOLE_MS - 1)).toBeNull();
    expect(reseedEntry(w, 9, lanes({ trails: 8 }), 200 + RESEED_CONSOLE_MS + 5)).toBeNull(); // nothing new
    expect(reseedEntry(w, 10, lanes({ trails: 8 }), 200 + RESEED_CONSOLE_MS + 10)?.message).toMatch(
      /: free particles —/,
    );
    // SH2: the output page reloaded (the engine counts from 0 again): its first re-seed is new
    const w1 = createReseedWatch();
    reseedEntry(w1, 5, [], 0);
    expect(reseedEntry(w1, 0, [], RESEED_CONSOLE_MS * 3)).toBeNull();
    expect(reseedEntry(w1, 1, [], RESEED_CONSOLE_MS * 4)?.message).toMatch(/free particles/);
    // a lane recreated (counter back to 0) is not a re-seed; its next growth is
    const w2 = createReseedWatch();
    reseedEntry(w2, 0, lanes({ voxels: 4 }), 0);
    expect(reseedEntry(w2, 0, lanes({ voxels: 0 }), RESEED_CONSOLE_MS * 3)).toBeNull();
    expect(reseedEntry(w2, 0, lanes({ voxels: 1 }), RESEED_CONSOLE_MS * 4)?.message).toMatch(
      /voxels/,
    );
  });
});

describe('startConsoleFeeds (U04)', () => {
  type Handler = (e: unknown) => void;
  const fakeEngine = () => {
    const hs = new Map<string, Set<Handler>>();
    return {
      on: (type: string, h: Handler) => {
        if (!hs.has(type)) hs.set(type, new Set());
        hs.get(type)!.add(h);
        return () => void hs.get(type)!.delete(h);
      },
      emit: (type: string, e: unknown) => {
        for (const h of hs.get(type) ?? []) h(e);
      },
      count: () => [...hs.values()].reduce((n, s) => n + s.size, 0),
    };
  };
  const hud = (panic: HostStats['panic'], lastGood: EngineHud['lastGood']['state'] = 'none') =>
    ({
      type: 'hud.tick',
      stage3: null,
      engine: {
        host: {
          panic,
          recovery: { state: 'ok', count: 0, lastMs: null, lastReason: null },
          failedPasses: [],
          skippedPasses: [],
        },
        lastGood: { state: lastGood, skipped: [] },
      },
    }) as unknown as EventOf<'hud.tick'>;

  it('SB04: logs the scripts.state the page got before the feeds mounted, once per state', () => {
    const early = {
      type: 'scripts.state',
      generation: 1,
      loading: false,
      changed: false,
      components: [],
      diagnostics: [{ file: 'scripts/a.ts', line: 1, col: 2, message: 'bad' }],
      notes: ['a note'],
    } as unknown as EventOf<'scripts.state'>;
    const log = createConsoleLog();
    const deps = {
      engine: fakeEngine() as unknown as NonNullable<ConsoleFeedDeps['engine']>,
      scriptsState: () => early,
    };
    startConsoleFeeds(log, deps)();
    expect(linesConsoleLog(log).map((e) => e.message)).toEqual(['scripts/a.ts:1:2 bad', 'a note']);
    startConsoleFeeds(log, deps)(); // a remount
    expect(linesConsoleLog(log)).toHaveLength(2);
  });

  it('feeds compile, MIDI, panic, last-good, capture and placement events into the log; stop detaches', async () => {
    const log = createConsoleLog();
    const engine = fakeEngine();
    let captureCb: ((s: CaptureStatus) => void) | null = null;
    let placementCb: ((s: PlacementState) => void) | null = null;
    let t = 0;
    const stop = startConsoleFeeds(log, {
      engine: engine as unknown as NonNullable<ConsoleFeedDeps['engine']>,
      capture: {
        onStatus: (cb) => {
          captureCb = cb;
          return () => (captureCb = null);
        },
      },
      placement: {
        get: async () => placement(),
        onChange: (cb) => {
          placementCb = cb;
          return () => (placementCb = null);
        },
      },
      functionInfo: (id) => ({ label: id === 'f' ? 'Free' : id, text: 'ab\ncdef' }),
      now: () => ++t,
    });
    await Promise.resolve();
    engine.emit('function.diagnostics', {
      id: 'f',
      diagnostics: [diag({ range: { from: 4, to: 5 } })],
    });
    engine.emit('function.diagnostics', { id: 'f', diagnostics: [] });
    engine.emit('midi.state', { type: 'midi.state', ...midi(['Pad']) });
    engine.emit('hud.tick', hud('off', 'restoring'));
    engine.emit('hud.tick', hud('blackout', 'restored'));
    engine.emit('hud.tick', hud('blackout', 'restored'));
    captureCb!(capture({ state: 'connected', link: 'usb' }));
    placementCb!(placement({ fullscreen: true, target: 'display', displayIndex: 0 }));
    const msgs = linesConsoleLog(log).map((l) => `${l.source}|${l.message}`);
    expect(msgs).toEqual([
      'output|output: beside the editor, windowed',
      'compile|Free: sketches/default/acceleration.glsl:2 undefined nope',
      'compile|Free: compiles again, errors cleared',
      'midi|MIDI device connected: Pad',
      'last-good|restoring the last good code',
      'panic|Blackout on: the output goes black (everything keeps running underneath)',
      'last-good|last good code restored',
      'capture|iPhone connected (USB)',
      'output|output: on display 1, fullscreen',
    ]);
    expect(linesConsoleLog(log)[0]!.time).toBe(1);
    stop();
    expect(engine.count()).toBe(0);
    expect(captureCb).toBeNull();
    expect(placementCb).toBeNull();
  });

  it('SA03: a script error is an error line naming the component type, the entity and the stage', () => {
    const log = createConsoleLog();
    const engine = fakeEngine();
    startConsoleFeeds(log, {
      engine: engine as unknown as NonNullable<ConsoleFeedDeps['engine']>,
    });
    engine.emit('script.error', {
      type: 'script.error',
      kind: 'component',
      componentType: 'spin',
      entity: 'e1',
      entityName: 'Cube',
      component: 'c-1',
      stage: 'update',
      message: 'x is not defined',
    });
    engine.emit('script.error', {
      type: 'script.error',
      kind: 'system',
      module: 'project',
      stage: 'fixedUpdate',
      order: 'after',
      message: 'boom',
    });
    expect(linesConsoleLog(log).map((l) => `${l.level}|${l.source}|${l.message}`)).toEqual([
      'error|script|spin on Cube: update threw: x is not defined (this component is off until Restart)',
      'error|script|project system (fixedUpdate, after) threw: boom (skipped until Restart)',
    ]);
  });

  it('SC04: a script API warning raised in the output window is a warn line in the Console', () => {
    const log = createConsoleLog();
    const engine = fakeEngine();
    startConsoleFeeds(log, {
      engine: engine as unknown as NonNullable<ConsoleFeedDeps['engine']>,
    });
    engine.emit('script.warn', {
      type: 'script.warn',
      message: 'render-riff/vfx: burst works only in Play on the output; ignored',
    });
    expect(linesConsoleLog(log).map((l) => `${l.level}|${l.source}|${l.message}`)).toEqual([
      'warn|script|render-riff/vfx: burst works only in Play on the output; ignored',
    ]);
  });

  it('SB06: an exception of a project script carries file / line / col in the line and the file to open', () => {
    expect(
      scriptErrorEntry({
        kind: 'component',
        componentType: 'boom',
        entity: 'e1',
        entityName: 'Cube',
        component: 'c',
        stage: 'update',
        message: 'boom 2',
        file: 'scripts/boom.ts',
        line: 2,
        col: 31,
      }),
    ).toEqual({
      level: 'error',
      source: 'script',
      file: 'scripts/boom.ts',
      message:
        'boom on Cube: update threw: boom 2 at scripts/boom.ts:2:31 (this component is off until Restart)',
    });
    // a built-in component: no file, no Open
    expect(
      scriptErrorEntry({
        kind: 'system',
        module: 'orbit',
        stage: 'update',
        order: 'after',
        message: 'x',
      }),
    ).not.toHaveProperty('file');
  });

  it('V02: a placement push before the get() reply is not undone by the older reply', async () => {
    const log = createConsoleLog();
    let placementCb: ((s: PlacementState) => void) | null = null;
    let reply: (s: PlacementState) => void = () => {};
    startConsoleFeeds(log, {
      placement: {
        get: () => new Promise<PlacementState>((res) => (reply = res)),
        onChange: (cb) => {
          placementCb = cb;
          return () => (placementCb = null);
        },
      },
    });
    placementCb!(placement({ fullscreen: true, target: 'display', displayIndex: 0 }));
    reply(placement()); // read before the change, answered after it
    await Promise.resolve();
    await Promise.resolve();
    expect(linesConsoleLog(log).map((l) => l.message)).toEqual([
      'output: on display 1, fullscreen',
    ]);
  });
});

describe('SB02 project scripts in the Console', () => {
  const state = (o: Partial<EventOf<'scripts.state'>> = {}): EventOf<'scripts.state'> => ({
    type: 'scripts.state',
    generation: 1,
    loading: false,
    changed: false,
    components: [],
    diagnostics: [],
    ...o,
  });
  const bad = { file: 'scripts/a.ts', line: 2, col: 5, message: 'syntax error: x' };
  it('logs the load problems of a new generation once', () => {
    expect(scriptsStateEntries(null, state({ diagnostics: [bad] }))).toEqual([
      {
        level: 'error',
        source: 'script',
        file: 'scripts/a.ts',
        message: 'scripts/a.ts:2:5 syntax error: x',
      },
    ]);
    const s = state({ diagnostics: [bad] });
    expect(scriptsStateEntries(s, { ...s, changed: true })).toEqual([
      expect.objectContaining({
        level: 'info',
        message: expect.stringContaining('Restart to apply'),
      }),
    ]);
    expect(scriptsStateEntries(s, state({ loading: true, diagnostics: [bad] }))).toEqual([]);
    expect(
      scriptsStateEntries(
        state({ generation: 0, loading: true }),
        state({ generation: 0, diagnostics: [{ ...bad, line: null, col: null }] }),
      ),
    ).toEqual([expect.objectContaining({ message: 'scripts/a.ts syntax error: x' })]);
  });
  it('SB04: shows the notes main sent with a newly loaded generation', () => {
    const note = 'scripts: .render-riff/ holds generated type definitions; add it to .gitignore';
    expect(scriptsStateEntries(null, state({ notes: [note] }))).toEqual([
      { level: 'info', source: 'script', message: note },
    ]);
    const s = state({ notes: [note] });
    expect(scriptsStateEntries(s, { ...s, changed: true })).toHaveLength(1); // only "Restart to apply"
    expect(scriptsStateEntries(s, state({ generation: 2, notes: [note] }))).toEqual([]); // kept
    // an editor linking late sees the note in the first state it gets
    expect(scriptsStateEntries(null, state({ generation: 2, notes: [note] }))).toHaveLength(1);
  });
  it("names a project script's place in a runtime exception", () => {
    expect(
      scriptErrorEntry({
        kind: 'component',
        componentType: 'spin',
        entity: 'e',
        entityName: 'Cube',
        component: 'c',
        stage: 'update',
        message: 'boom',
        file: 'scripts/spin.ts',
        line: 4,
        col: 9,
      }).message,
    ).toBe(
      'spin on Cube: update threw: boom at scripts/spin.ts:4:9 (this component is off until Restart)',
    );
  });
});
