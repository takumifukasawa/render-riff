import {
  activeComponentDefinitions,
  createBuiltinModuleRegistry,
  defineComponent,
  defineModule,
  IPHONE_MODULE,
  prop,
  registerModule,
  setModuleEnabled,
} from '@render-riff/scene';
import { describe, expect, it } from 'vitest';
import type { ScriptModulesInfo, ScriptsBegin } from '../../../shared/scripts';
import { CORE_API, PROJECT_MODULE, scriptApiOf, scriptModulesInfo } from './script-api';
import {
  applyScriptLoad,
  createScriptLoader,
  loadScripts,
  locateScriptError,
} from './script-loader';

const spin = defineComponent({ id: 'spin', props: { speed: prop.number({ default: 90 }) } });

function setup(
  begin: Partial<ScriptsBegin>,
  modules: Record<string, Record<string, unknown> | Error>,
) {
  const registry = createBuiltinModuleRegistry();
  const asked: ScriptModulesInfo[] = [];
  const g: Record<string, unknown> = {};
  const loader = createScriptLoader({
    registry,
    global: g,
    api: {
      begin: (m) => {
        asked.push(m);
        return Promise.resolve({ gen: 3, files: [], edits: {}, diagnostics: [], ...begin });
      },
    },
    importUrl: (url) => {
      const m = modules[url];
      return m instanceof Error ? Promise.reject(m) : Promise.resolve(m ?? {});
    },
  });
  return { registry, loader, asked, g };
}

describe('script API objects', () => {
  it('render-riff carries the definers and the core exports; names come from the objects', () => {
    const r = createBuiltinModuleRegistry();
    registerModule(r, defineModule({ name: '@someone/off', exports: { boom: 1 } }));
    setModuleEnabled(r, '@someone/off', false);
    const api = scriptApiOf(r);
    expect(api['render-riff']).toMatchObject({ ...CORE_API });
    expect(Object.keys(api['render-riff']!)).toEqual(
      expect.arrayContaining(['defineComponent', 'defineModule', 'prop', 'Entity', 'Orbit']),
    );
    const info = scriptModulesInfo(r, api);
    expect(info.active['render-riff']).toEqual(Object.keys(api['render-riff']!).sort());
    expect(info.active['render-riff/vfx']).toEqual(['burst']); // SC04b
    expect(info.inactive).toEqual(['@someone/off']);
  });

  it('SC02: render-riff/midi gives cc / ccRaw / notes; disabled, it is listed inactive', () => {
    const r = createBuiltinModuleRegistry();
    const api = scriptApiOf(r);
    expect(scriptModulesInfo(r, api).active['render-riff/midi']).toEqual(['cc', 'ccRaw', 'notes']);
    setModuleEnabled(r, 'render-riff/midi', false);
    const info = scriptModulesInfo(r, scriptApiOf(r));
    expect(info.active['render-riff/midi']).toBeUndefined();
    expect(info.inactive).toEqual(['render-riff/midi']);
  });
});

describe('SC01: the iPhone plugin in the script API', () => {
  it('enabled: render-riff/iphone exports the pose API; disabled: listed inactive (no shim)', () => {
    const r = createBuiltinModuleRegistry();
    const api = scriptApiOf(r);
    expect(scriptModulesInfo(r, api).active[IPHONE_MODULE]).toEqual([
      'IphoneCamera',
      'getPose',
      'getTrackingState',
    ]);
    setModuleEnabled(r, IPHONE_MODULE, false);
    const off = scriptModulesInfo(r, api);
    expect(off.active[IPHONE_MODULE]).toBeUndefined();
    expect(off.inactive).toContain(IPHONE_MODULE);
  });
});

describe('loadScripts', () => {
  it('F6-4: imports from the URL scriptUrl gives (default rr-script:)', async () => {
    const urls: string[] = [];
    const loader = createScriptLoader({
      registry: createBuiltinModuleRegistry(),
      global: {},
      api: {
        begin: () =>
          Promise.resolve({ gen: 5, files: ['scripts/spin.ts'], edits: {}, diagnostics: [] }),
      },
      scriptUrl: (gen, file) => `./g${gen}/${file.replace(/\.ts$/, '.js')}`,
      importUrl: (url) => {
        urls.push(url);
        return Promise.resolve({ Spin: spin });
      },
    });
    const load = await loadScripts(loader);
    expect(urls).toEqual(['./g5/scripts/spin.js']);
    expect(load.components.map((c) => c.exportName)).toEqual(['Spin']);
  });

  it('imports every file of the generation and finds their component definitions', async () => {
    const { loader, registry, asked, g } = setup(
      { files: ['scripts/spin.ts', 'scripts/util.ts'] },
      {
        'rr-script://g3/scripts/spin.ts': { Spin: spin, VERSION: 1 },
        'rr-script://g3/scripts/util.ts': { K: 2, Again: spin },
      },
    );
    const load = await loadScripts(loader);
    expect(g['__rrScriptApi']).toBeDefined();
    expect(asked[0]!.active['render-riff']).toContain('defineComponent');
    expect(load.gen).toBe(3);
    expect(load.components).toEqual([{ def: spin, file: 'scripts/spin.ts', exportName: 'Spin' }]);
    expect(load.diagnostics).toEqual([]);
    applyScriptLoad(registry, load);
    expect(activeComponentDefinitions(registry)).toContain(spin);
    // a later generation replaces the project module
    const spin2 = defineComponent({ id: 'spin2' });
    applyScriptLoad(registry, {
      ...load,
      components: [{ def: spin2, file: 'x', exportName: 'S' }],
    });
    expect(activeComponentDefinitions(registry)).toContain(spin2);
    expect(activeComponentDefinitions(registry)).not.toContain(spin);
    expect([...registry.modules.keys()].filter((n) => n === PROJECT_MODULE)).toHaveLength(1);
  });

  it("keeps main's diagnostics once, even when importers fail with the same error", async () => {
    const d = { file: 'scripts/util.ts', line: 2, col: 11, message: 'syntax error: x' };
    const thrown = () => Object.assign(new SyntaxError('x'), { rrScript: d });
    const { loader } = setup(
      { files: ['scripts/spin.ts', 'scripts/util.ts'], diagnostics: [d] },
      {
        'rr-script://g3/scripts/spin.ts': thrown(),
        'rr-script://g3/scripts/util.ts': thrown(),
      },
    );
    const load = await loadScripts(loader);
    expect(load.diagnostics).toEqual([d]);
    expect(load.components).toEqual([]);
  });

  it('maps a top-level throw to its source line / col (edits undone)', async () => {
    const err = new Error('boom');
    err.stack = 'Error: boom\n    at rr-script://g3/scripts/top.ts:1:49';
    const { loader } = setup(
      {
        files: ['scripts/top.ts'],
        edits: { 'scripts/top.ts': [{ line: 1, col: 20, oldLen: 6, newLen: 9 }] },
      },
      { 'rr-script://g3/scripts/top.ts': err },
    );
    const load = await loadScripts(loader);
    expect(load.diagnostics).toEqual([
      {
        file: 'scripts/top.ts',
        line: 1,
        col: 46,
        message: 'Error at load (top-level code): boom',
      },
    ]);
  });

  it('says why when the request never reached main (CSP / fetch)', async () => {
    const { loader } = setup(
      { files: ['scripts/a.ts'] },
      {
        'rr-script://g3/scripts/a.ts': new TypeError(
          'Failed to fetch dynamically imported module: rr-script://g3/scripts/a.ts',
        ),
      },
    );
    const [d] = (await loadScripts(loader)).diagnostics;
    expect(d).toMatchObject({ file: 'scripts/a.ts', line: null, col: null });
    expect(d!.message).toContain('Content-Security-Policy');
  });

  it('refuses a component id taken by another module or another file (the first one stays)', async () => {
    const orbit = defineComponent({ id: 'orbit' });
    const other = defineComponent({ id: 'spin' });
    const { loader } = setup(
      { files: ['scripts/a.ts', 'scripts/b.ts'] },
      {
        'rr-script://g3/scripts/a.ts': { Spin: spin, Orbit: orbit },
        'rr-script://g3/scripts/b.ts': { Spin2: other },
      },
    );
    const load = await loadScripts(loader);
    expect(load.components.map((c) => c.def)).toEqual([spin]);
    expect(load.diagnostics.map((d) => d.message)).toEqual([
      'component id orbit (Orbit) is already defined by render-riff: ignored',
      'component id spin (Spin2) is already defined in scripts/a.ts (Spin): ignored',
    ]);
  });
});

describe('locateScriptError', () => {
  it('finds the first project-script frame and rewrites the stack', async () => {
    const { loader } = setup(
      {
        files: [],
        edits: { 'scripts/spin.ts': [{ line: 8, col: 3, oldLen: 3, newLen: 6 }] },
      },
      {},
    );
    await loadScripts(loader);
    const e = new Error('nope');
    e.stack =
      'Error: nope\n    at update (rr-script://g3/scripts/spin.ts:8:20)\n    at x (y.js:1:1)';
    expect(locateScriptError(loader, e)).toEqual({
      file: 'scripts/spin.ts',
      line: 8,
      col: 17,
      stack: 'Error: nope\n    at update (scripts/spin.ts:8:17)\n    at x (y.js:1:1)',
    });
    expect(locateScriptError(loader, new Error('app'))).toBeNull();
    expect(locateScriptError(loader, 'str')).toBeNull();
  });
});

describe('RB02: a load that never settles times out', () => {
  const never = <T>() => new Promise<T>(() => {});

  it('a file whose top-level code never finishes is a diagnostic for that file; the others load', async () => {
    const registry = createBuiltinModuleRegistry();
    const loader = createScriptLoader({
      registry,
      global: {},
      loadTimeoutMs: 20,
      api: {
        begin: () =>
          Promise.resolve({
            gen: 1,
            files: ['scripts/a.ts', 'scripts/b.ts'],
            edits: {},
            diagnostics: [],
          }),
      },
      importUrl: (url) => (url.includes('a.ts') ? never() : Promise.resolve({ Spin: spin })),
    });
    const load = await loadScripts(loader);
    expect(load.components.map((c) => c.file)).toEqual(['scripts/b.ts']);
    expect(load.diagnostics).toEqual([
      {
        file: 'scripts/a.ts',
        line: null,
        col: null,
        message: expect.stringContaining('did not finish within'),
      },
    ]);
  });

  it('a scripts:begin main never answers rejects (the load fails with a diagnostic upstream)', async () => {
    const loader = createScriptLoader({
      registry: createBuiltinModuleRegistry(),
      global: {},
      loadTimeoutMs: 20,
      api: { begin: () => never() },
    });
    await expect(loadScripts(loader)).rejects.toThrow(/scripts:begin.*within/);
  });

  it('the trust prompt is not a hang: begin waits while main says it is asking', async () => {
    let asking = true;
    let answer: ((b: ScriptsBegin) => void) | null = null;
    const loader = createScriptLoader({
      registry: createBuiltinModuleRegistry(),
      global: {},
      loadTimeoutMs: 10,
      api: {
        begin: () => new Promise<ScriptsBegin>((r) => (answer = r)),
        trustAsking: () => Promise.resolve(asking),
      },
    });
    const run = loadScripts(loader);
    await new Promise((r) => setTimeout(r, 50)); // several timeouts' worth
    asking = false;
    answer!({ gen: 2, files: [], edits: {}, diagnostics: [] });
    await expect(run).resolves.toMatchObject({ gen: 2 });
  });

  it('a begin still pending once the prompt is answered times out', async () => {
    let asking = true;
    const loader = createScriptLoader({
      registry: createBuiltinModuleRegistry(),
      global: {},
      loadTimeoutMs: 10,
      api: { begin: () => never(), trustAsking: () => Promise.resolve(asking) },
    });
    const run = loadScripts(loader);
    await new Promise((r) => setTimeout(r, 30));
    asking = false;
    await expect(run).rejects.toThrow(/scripts:begin/);
  });
});
