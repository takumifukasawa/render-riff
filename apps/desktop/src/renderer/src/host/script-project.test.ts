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
  const loader = createScriptLoader({
    registry,
    global: {},
    api: {
      begin: (_m, purpose) => {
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
              }),
            },
      ),
  });
  const p = createScriptProject({
    loader,
    registry,
    sceneRegistry,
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
    save: (v: number) => (version = v),
  };
}

describe('script project', () => {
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
