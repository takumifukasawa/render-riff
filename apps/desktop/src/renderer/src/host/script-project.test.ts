import {
  activeComponentDefinitions,
  createBuiltinModuleRegistry,
  createCoreRegistry,
  defineComponent,
  prop,
} from '@render-riff/scene';
import { describe, expect, it } from 'vitest';
import type { ScriptsBegin } from '../../../shared/scripts';
import { createScriptLoader } from '../scripts/script-loader';
import type { ScriptsStateEvent } from './protocol';
import {
  createScriptProject,
  noteScriptsChanged,
  reloadScriptProject,
  scriptProjectLive,
  stopScriptProject,
} from './script-project';

function setup(onBegin: () => void = () => {}) {
  const registry = createBuiltinModuleRegistry();
  const sceneRegistry = createCoreRegistry();
  let files = ['scripts/spin.ts'];
  let gen = 0;
  let version = 1;
  const begins: number[] = [];
  const purposes: (string | undefined)[] = [];
  const events: ScriptsStateEvent[] = [];
  let playing = false;
  let notes: string[] | undefined;
  let config: unknown;
  let configError: Error | null = null;
  let beginError: Error | null = null;
  const inactive: string[][] = [];
  const loader = createScriptLoader({
    registry,
    global: {},
    api: {
      begin: (m, purpose) => {
        if (beginError) return Promise.reject(beginError);
        inactive.push([...m.inactive]);
        begins.push(++gen);
        purposes.push(purpose);
        onBegin();
        return Promise.resolve<ScriptsBegin>({
          gen,
          files,
          edits: {},
          diagnostics: [],
          ...(notes ? { notes } : {}),
        });
      },
    },
    importUrl: (url) =>
      Promise.resolve(
        url.includes('gone')
          ? {}
          : {
              Spin: defineComponent({
                id: 'spin',
                props: { v: prop.number({ default: version }) },
                events: { pulse: () => {}, flash: () => {} },
              }),
            },
      ),
  });
  const p = createScriptProject({
    loader,
    registry,
    sceneRegistry,
    moduleConfig: () => (configError ? Promise.reject(configError) : Promise.resolve(config)),
    playing: () => playing,
    emit: (e) => events.push(e),
    log: () => {},
  });
  return {
    p,
    registry,
    sceneRegistry,
    setFiles: (f: string[]) => (files = f),
    begins,
    purposes,
    events,
    setPlaying: (v: boolean) => (playing = v),
    setNotes: (n: string[] | undefined) => (notes = n),
    setConfig: (c: unknown) => (config = c),
    failConfig: (e: Error | null) => (configError = e),
    failBegin: (e: Error | null) => (beginError = e),
    inactive,
    save: (v: number) => (version = v),
  };
}

describe('script project', () => {
  it('SC04: project.json modules switch plugins off before the load; the event lists every module', async () => {
    const { p, events, inactive, setConfig } = setup();
    await reloadScriptProject(p);
    expect(inactive.at(-1)).toEqual([]);
    expect(events.at(-1)!.modules!.every((m) => m.state === 'enabled')).toBe(true);
    setConfig({ 'render-riff/midi': { enabled: false } });
    await reloadScriptProject(p);
    expect(inactive.at(-1)).toEqual(['render-riff/midi']);
    const e = events.at(-1)!;
    expect(e.modules!.find((m) => m.name === 'render-riff/midi')).toMatchObject({
      state: 'disabled',
    });
    expect(e.diagnostics).toEqual([]);
    // the entry gone: on again at the next load
    setConfig(undefined);
    await reloadScriptProject(p);
    expect(inactive.at(-1)).toEqual([]);
  });

  it('SC04: an always-on module in project.json modules is ignored with a project.json diagnostic', async () => {
    const { p, events, inactive, setConfig } = setup();
    setConfig({ 'render-riff/vfx': { enabled: false } });
    await reloadScriptProject(p);
    expect(inactive.at(-1)).toEqual([]);
    expect(events.at(-1)!.diagnostics[0]).toMatchObject({
      file: 'project.json',
      message: expect.stringContaining('render-riff/vfx is always on'),
    });
  });

  it('RC02 CC3: an unreadable project.json keeps every plugin on and says so in a project.json diagnostic', async () => {
    const { p, events, inactive, failConfig } = setup();
    failConfig(new Error('project.json is unusable (not JSON): every plugin stays on'));
    await reloadScriptProject(p);
    expect(inactive.at(-1)).toEqual([]);
    expect(events.at(-1)!.diagnostics[0]).toMatchObject({
      file: 'project.json',
      message: expect.stringContaining('not JSON'),
    });
  });

  it('RC02 CC4: after a failed load the event still lists the modules (an error state, not "not loaded")', async () => {
    const { p, events, failBegin } = setup();
    failBegin(new Error('boom'));
    await reloadScriptProject(p);
    const e = events.at(-1)!;
    expect(e.diagnostics[0]!.message).toContain('could not load');
    expect(e.modules!.length).toBeGreaterThan(0);
  });

  it('SB03: a load registers the component types in the scene registry (Missing when gone)', async () => {
    const { p, sceneRegistry, setFiles } = setup();
    await reloadScriptProject(p);
    const t = sceneRegistry.components.get('spin');
    expect(t).toMatchObject({ owner: 'project', label: 'Spin' });
    expect(t?.props?.map((m) => m.key)).toEqual(['v']);
    setFiles(['scripts/gone.ts']);
    await reloadScriptProject(p);
    expect(sceneRegistry.components.has('spin')).toBe(false);
  });

  it('SB04: a note main sends once stays in the state of the later generations', async () => {
    const { p, events, setNotes } = setup();
    setNotes(['hint']);
    await reloadScriptProject(p);
    setNotes(undefined);
    await reloadScriptProject(p);
    expect(events.at(-1)).toMatchObject({ generation: 2, notes: ['hint'] });
  });

  it('a load registers the components and sends their schema', async () => {
    const { p, registry, events } = setup();
    await reloadScriptProject(p);
    expect(events[0]).toMatchObject({ loading: true, generation: 0 });
    const last = events.at(-1)!;
    expect(last).toMatchObject({ generation: 1, loading: false, changed: false, diagnostics: [] });
    expect(last.components).toEqual([
      {
        id: 'spin',
        file: 'scripts/spin.ts',
        exportName: 'Spin',
        props: [expect.objectContaining({ key: 'v', kind: 'number', default: 1 })],
        // CA3 (0037 §5.2): the marker event names it handles, in declaration order
        events: ['pulse', 'flash'],
      },
    ]);
    expect(activeComponentDefinitions(registry).map((d) => d.id)).toContain('spin');
  });

  it('asking twice before the load starts gives one load', async () => {
    const { p, begins } = setup();
    const a = reloadScriptProject(p);
    const b = reloadScriptProject(p);
    expect(a).toBe(b);
    await a;
    expect(begins).toEqual([1]);
  });

  it('Edit: a save re-imports for the schema', async () => {
    const { p, events, save } = setup();
    await reloadScriptProject(p);
    save(2);
    noteScriptsChanged(p);
    await p.queue;
    expect(events.at(-1)).toMatchObject({ generation: 2, changed: false });
    expect(events.at(-1)!.components[0]!.props[0]!.default).toBe(2);
  });

  it('Play: a save changes nothing but `changed`; the next load clears it; Stop imports it', async () => {
    const { p, events, begins, setPlaying } = setup();
    await reloadScriptProject(p);
    setPlaying(true);
    noteScriptsChanged(p);
    await p.queue;
    expect(begins).toEqual([1]);
    expect(events.at(-1)).toMatchObject({ generation: 1, changed: true });
    await reloadScriptProject(p); // Restart
    expect(events.at(-1)).toMatchObject({ generation: 2, changed: false });
    noteScriptsChanged(p);
    setPlaying(false);
    stopScriptProject(p);
    await p.queue;
    expect(events.at(-1)).toMatchObject({ generation: 3, changed: false });
    stopScriptProject(p); // nothing changed: no load
    await p.queue;
    expect(begins).toEqual([1, 2, 3]);
  });

  it('a save during a Play load stays `changed` (a save before it starts is in it)', async () => {
    let during = false;
    const { p, events, setPlaying } = setup(() => {
      if (during) noteScriptsChanged(p);
    });
    setPlaying(true);
    const first = reloadScriptProject(p);
    noteScriptsChanged(p); // before the load started: the load reads it
    await first;
    expect(events.at(-1)).toMatchObject({ generation: 1, changed: false });
    during = true;
    await reloadScriptProject(p);
    expect(events.at(-1)).toMatchObject({ generation: 2, changed: true });
  });

  it('a failing begin is a diagnostic, not a stuck load', async () => {
    const registry = createBuiltinModuleRegistry();
    const events: ScriptsStateEvent[] = [];
    const p = createScriptProject({
      loader: createScriptLoader({
        registry,
        global: {},
        api: { begin: () => Promise.reject(new Error('no main')) },
      }),
      registry,
      playing: () => false,
      emit: (e) => events.push(e),
      log: () => {},
    });
    await reloadScriptProject(p);
    expect(events.at(-1)).toMatchObject({
      loading: false,
      diagnostics: [{ file: 'scripts', message: expect.stringContaining('no main') }],
    });
  });
});

describe('SB05: load purpose and liveness', () => {
  it('a queued load keeps the strongest purpose that joined it', async () => {
    const { p, purposes } = setup();
    await reloadScriptProject(p); // schema
    void reloadScriptProject(p, 'schema'); // waits
    void reloadScriptProject(p, 'play'); // joins: play wins
    await reloadScriptProject(p, 'resume'); // joins: still play
    expect(purposes).toEqual(['schema', 'play']);
  });

  it('live while a load runs, or while running with files loaded', async () => {
    const { p, setFiles } = setup();
    expect(scriptProjectLive(p, true)).toBe(false); // nothing loaded yet
    const run = reloadScriptProject(p);
    expect(scriptProjectLive(p, false)).toBe(true); // top-level code may run
    await run;
    expect(scriptProjectLive(p, false)).toBe(false);
    expect(scriptProjectLive(p, true)).toBe(true);
    setFiles([]);
    await reloadScriptProject(p);
    expect(scriptProjectLive(p, true)).toBe(false); // no project code
  });
});

describe('RB02: a load that never settles does not wedge the queue', () => {
  it('a top-level await that never settles times out; the queued Play / Restart / Edit save loads', async () => {
    const registry = createBuiltinModuleRegistry();
    const events: ScriptsStateEvent[] = [];
    const logged: string[] = [];
    let hang = true;
    let gen = 0;
    const p = createScriptProject({
      loader: createScriptLoader({
        registry,
        global: {},
        loadTimeoutMs: 20,
        api: {
          begin: () =>
            Promise.resolve<ScriptsBegin>({
              gen: ++gen,
              files: ['scripts/a.ts'],
              edits: {},
              diagnostics: [],
            }),
        },
        importUrl: () =>
          hang
            ? new Promise(() => {})
            : Promise.resolve({ Spin: defineComponent({ id: 'spin', props: {} }) }),
      }),
      registry,
      playing: () => false,
      emit: (e) => events.push(e),
      log: (_l, line) => logged.push(line),
    });
    const first = reloadScriptProject(p, 'play'); // Play: a.ts hangs at load
    await new Promise((r) => setTimeout(r, 0)); // the load has started (its import pending)
    hang = false; // the user fixes the file
    const restart = reloadScriptProject(p, 'play'); // Restart: queued behind it
    await first;
    expect(logged.join('\n')).toMatch(/scripts\/a\.ts.*did not finish within/);
    expect(events.find((e) => e.generation === 1)?.diagnostics).toEqual([
      expect.objectContaining({ file: 'scripts/a.ts' }),
    ]);
    await restart;
    expect(p.state).toMatchObject({ generation: 2, loading: false, diagnostics: [] });
    expect(activeComponentDefinitions(registry).map((c) => c.id)).toContain('spin');
    // an Edit save loads too
    noteScriptsChanged(p);
    await p.queue;
    expect(p.state.generation).toBe(3);
  });

  it('a scripts:begin main never answers fails the load with a diagnostic; the next load runs', async () => {
    const registry = createBuiltinModuleRegistry();
    let answer = false;
    let gen = 0;
    const p = createScriptProject({
      loader: createScriptLoader({
        registry,
        global: {},
        loadTimeoutMs: 20,
        api: {
          begin: () =>
            answer
              ? Promise.resolve<ScriptsBegin>({ gen: ++gen, files: [], edits: {}, diagnostics: [] })
              : new Promise(() => {}),
        },
      }),
      registry,
      playing: () => false,
      emit: () => {},
      log: () => {},
    });
    await reloadScriptProject(p, 'play');
    expect(p.state).toMatchObject({
      loading: false,
      diagnostics: [{ file: 'scripts', message: expect.stringContaining('scripts:begin') }],
    });
    answer = true;
    await reloadScriptProject(p, 'play');
    expect(p.state).toMatchObject({ generation: 1, diagnostics: [] });
  });
});

describe('RB02: `loading` stays on while another load is queued', () => {
  it('only the last load of a run turns loading off: live stays true, no loading:false in between', async () => {
    const { p, events } = setup();
    const first = reloadScriptProject(p);
    await Promise.resolve(); // the first load has started
    const second = reloadScriptProject(p, 'play'); // queued behind it
    expect(first).not.toBe(second);
    await first;
    expect(p.state.loading).toBe(true);
    expect(scriptProjectLive(p, false)).toBe(true); // the heartbeat says live
    await second;
    expect(p.state.loading).toBe(false);
    // the editor (repair runs on !loading) saw loading:false only at the end
    const offs = events.map((e, i) => (e.loading ? -1 : i)).filter((i) => i >= 0);
    expect(offs).toEqual([events.length - 1]);
  });

  it('a failing load with another queued keeps loading on too', async () => {
    const registry = createBuiltinModuleRegistry();
    let n = 0;
    const p = createScriptProject({
      loader: createScriptLoader({
        registry,
        global: {},
        api: {
          begin: () =>
            ++n === 1
              ? Promise.reject(new Error('no main'))
              : Promise.resolve<ScriptsBegin>({ gen: n, files: [], edits: {}, diagnostics: [] }),
        },
      }),
      registry,
      playing: () => false,
      emit: () => {},
      log: () => {},
    });
    const first = reloadScriptProject(p);
    await Promise.resolve(); // the first load has started
    const second = reloadScriptProject(p);
    expect(first).not.toBe(second);
    await first;
    expect(p.state.loading).toBe(true);
    await second;
    expect(p.state.loading).toBe(false);
  });
});
