import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_SDF_MAP_GLSL } from '@render-riff/render-graph/standard';
import type { CompileResult } from '@render-riff/shader-compiler-wasm/types';
import type { CompileRequest, CompileResponse } from '../../../shared/compiler-protocol';
import type { SketchApi } from '../../../shared/preload-api';
import type { EditorDiagnostic } from '../editor/diagnostics';
import { MAX_SDF_MAP_FILES } from '@render-riff/scene';
import {
  applySdfMaps,
  createSdfMaps,
  disposeSdfMaps,
  pendingSdfMaps,
  releaseSdfMap,
  statsSdfMaps,
  swapSdfMaps,
  syncSdfMaps,
  type SdfMapsDeps,
} from './sdf-maps';

const tick = () => new Promise((r) => setTimeout(r, 0));

// naga refuses every text: no GPU work is reached (the apply ends at compile-failed)
const failed = (req: CompileRequest): CompileResponse => ({
  sketchPath: req.sketchPath,
  fragmentId: req.fragmentId,
  revision: req.revision,
  result: {
    ok: false,
    wgsl: null,
    map: [],
    diagnostics: [{ stage: 'parse', message: 'nope', location: null }],
    assembledGlsl: '',
    fragments: [],
  } as CompileResult,
  hostError: null,
  timing: { convertMs: 0, utilityRoundTripMs: 0, ipcRoundTripMs: 0 },
  wasmLoads: 1,
});

// naga accepts the text (the apply goes on to the GPU side)
const compiledOk = (req: CompileRequest): CompileResponse => ({
  ...failed(req),
  result: {
    ok: true,
    wgsl: '/* wgsl */',
    map: [],
    diagnostics: [],
    assembledGlsl: '',
    fragments: [],
  } as unknown as CompileResult,
});

function setup(
  o: {
    ready?: Promise<void>;
    has?: Set<string>;
    /** Throws like main's per-sketch watch cap after this many distinct files. */
    loadCap?: number;
    loadError?: () => Error | null;
    compile?: (req: CompileRequest) => CompileResponse;
    device?: () => GPUDevice | null;
    acquire?: () => Promise<GPUDevice>;
    now?: () => number;
    /** The text on disk (default: a sphere with the file's name). */
    disk?: (file: string) => string;
    applied?: Map<string, string>;
    released?: string[];
    loadGate?: () => Promise<void>;
  } = {},
) {
  const compiled: CompileRequest[] = [];
  const loads: [string, string | undefined, string | undefined][] = [];
  const distinct = new Set<string>();
  const sketch: SketchApi = {
    list: async () => [],
    load: async (name, file, fallback) => {
      loads.push([name, file, fallback]);
      await o.loadGate?.();
      const err = o.loadError?.();
      if (err) throw err;
      if (o.loadCap !== undefined && !distinct.has(String(file))) {
        if (distinct.size >= o.loadCap) throw new Error(`sketch ${name}: too many files`);
        distinct.add(String(file));
      }
      if (o.disk) return o.disk(String(file));
      return `// ${file}\nfloat map(vec3 p) { return length(p) - 0.5; }\n`;
    },
    functionFiles: async () => ({}),
    save: async () => {},
    replace: async () => ({ ok: true }),
    onExternalChange: () => () => {},
    watchFolder: () => () => {},
  };
  const diags: string[] = [];
  const lists = new Map<string, readonly EditorDiagnostic[]>();
  const d: SdfMapsDeps = {
    device: o.device ?? (() => null),
    acquire: o.acquire ?? (() => new Promise(() => {})),
    compile: async (req) => {
      compiled.push(req);
      return (o.compile ?? failed)(req);
    },
    onDiagnostics: (id, list) => {
      diags.push(id);
      lists.set(id, list);
    },
    sketch,
    ready: () => o.ready ?? Promise.resolve(),
    hasSource: (id) => (o.has?.has(id) || o.applied?.has(id)) ?? false,
    appliedText: (id) => o.applied?.get(id),
    onReleased: (id) => {
      o.applied?.delete(id);
      o.released?.push(id);
    },
    ...(o.now ? { now: o.now } : {}),
  };
  return { maps: createSdfMaps(d), compiled, loads, diags, lists };
}

describe('engine-side SDF map files (T416)', () => {
  it('RX1: a referenced file is pending until its first compile ended, also when it failed', async () => {
    let done!: () => void;
    const t = setup({ ready: new Promise<void>((r) => (done = r)) });
    const files = ['sphere.glsl', 'bad name.glsl'];
    expect(pendingSdfMaps(t.maps, files)).toEqual(['sphere.glsl']); // before the frame's sync
    syncSdfMaps(t.maps, files);
    expect(pendingSdfMaps(t.maps, files)).toEqual(['sphere.glsl']);
    done();
    await tick();
    expect(t.compiled).toHaveLength(1);
    expect(pendingSdfMaps(t.maps, files)).toEqual([]);
  });

  it('RX1: a file that cannot be read is not pending', async () => {
    const t = setup({ loadError: () => new Error('EACCES') });
    syncSdfMaps(t.maps, ['sphere.glsl']);
    await tick();
    expect(pendingSdfMaps(t.maps, ['sphere.glsl'])).toEqual([]);
  });

  it('a referenced file gets a slot and is loaded (default sphere if missing) once the restore is done', async () => {
    let done!: () => void;
    const ready = new Promise<void>((r) => (done = r));
    const t = setup({ ready });
    syncSdfMaps(t.maps, ['sphere.glsl', 'bad name.glsl']);
    expect(statsSdfMaps(t.maps).files.map((f) => f.id)).toEqual(['sdf.sphere']);
    await tick();
    expect(t.loads).toEqual([]); // waits for the restore
    done();
    await vi.waitFor(() => expect(t.compiled).toHaveLength(1));
    expect(t.loads).toEqual([['sdf', 'sphere.glsl', DEFAULT_SDF_MAP_GLSL]]);
    expect(t.compiled[0]!.fragmentId).toBe('map');
    expect(t.compiled[0]!.sketchPath).toBe('sdf/sphere.glsl');
    await vi.waitFor(() => expect(t.diags).toEqual(['sdf.sphere']));
    // seen again: no second load
    syncSdfMaps(t.maps, ['sphere.glsl']);
    await tick();
    expect(t.loads).toHaveLength(1);
  });

  it('a file with a saved / applied source is not auto-loaded', async () => {
    const t = setup({ has: new Set(['sdf.sphere']) });
    syncSdfMaps(t.maps, ['sphere.glsl']);
    await tick();
    await tick();
    expect(t.loads).toEqual([]);
  });

  it('each file applies on its own controller; other ids are not SDF maps', async () => {
    const t = setup();
    expect(applySdfMaps(t.maps, 'scene.surface', 'x')).toBeUndefined();
    const a = await applySdfMaps(t.maps, 'sdf.a', 'float map(vec3 p) { return 1.0; }');
    const b = await applySdfMaps(t.maps, 'sdf.b', 'float map(vec3 p) { return 1.0; }');
    expect([a?.status, b?.status]).toEqual(['compile-failed', 'compile-failed']);
    expect(t.compiled.map((r) => r.sketchPath)).toEqual(['sdf/a.glsl', 'sdf/b.glsl']);
    // an applied file is never auto-loaded afterwards
    syncSdfMaps(t.maps, ['a.glsl']);
    await tick();
    expect(t.loads).toEqual([]);
    disposeSdfMaps(t.maps);
    expect(statsSdfMaps(t.maps).files).toEqual([]);
  });
});

describe('SDF map files: limit and retries (R411, review 4b A3 / F4)', () => {
  const files = (n: number) => Array.from({ length: n }, (_, i) => `m${i}.glsl`);

  it('files over the limit get no slot, an error diagnostic once, and no load on later scene changes', async () => {
    const t = setup({ loadCap: MAX_SDF_MAP_FILES });
    const all = files(MAX_SDF_MAP_FILES + 1);
    syncSdfMaps(t.maps, all);
    await vi.waitFor(() => expect(t.compiled).toHaveLength(MAX_SDF_MAP_FILES));
    const over = `sdf.m${MAX_SDF_MAP_FILES}`;
    expect(statsSdfMaps(t.maps).files).toHaveLength(MAX_SDF_MAP_FILES);
    expect(statsSdfMaps(t.maps).overLimit).toEqual([`m${MAX_SDF_MAP_FILES}.glsl`]);
    expect(t.lists.get(over)?.[0]?.message).toMatch(/too many SDF map files/);
    for (let i = 0; i < 5; i++) syncSdfMaps(t.maps, all); // a gizmo drag: one sync per batch
    await tick();
    expect(t.loads).toHaveLength(MAX_SDF_MAP_FILES);
    expect(t.diags.filter((id) => id === over)).toHaveLength(1);
    // an apply of a file over the limit is refused (no unbounded slots)
    expect(() => applySdfMaps(t.maps, 'sdf.extra', 'float map(vec3 p) { return 1.0; }')).toThrow(
      /too many SDF map files/,
    );
  });

  it('PB07: a long session of renames never fills the slots (releaseSdfMap frees the old one)', async () => {
    const t = setup({ loadCap: MAX_SDF_MAP_FILES });
    let current = 'r0.glsl';
    syncSdfMaps(t.maps, [current]);
    await vi.waitFor(() => expect(t.compiled).toHaveLength(1));
    for (let i = 1; i <= MAX_SDF_MAP_FILES * 2; i++) {
      expect(releaseSdfMap(t.maps, current)).toBe(true);
      current = `r${i}.glsl`;
      syncSdfMaps(t.maps, [current]);
    }
    await tick();
    expect(statsSdfMaps(t.maps).files.map((f) => f.file)).toEqual([current]);
    expect(statsSdfMaps(t.maps).overLimit).toEqual([]);
    expect(releaseSdfMap(t.maps, 'nothing.glsl')).toBe(false);
  });

  it('a file read error is reported on the function and retried after a backoff, not on every scene change', async () => {
    let now = 0;
    let fail = true;
    const t = setup({ now: () => now, loadError: () => (fail ? new Error('EACCES') : null) });
    syncSdfMaps(t.maps, ['a.glsl']);
    await vi.waitFor(() => expect(t.lists.get('sdf.a')?.[0]?.message).toMatch(/EACCES/));
    for (let i = 0; i < 5; i++) syncSdfMaps(t.maps, ['a.glsl']);
    swapSdfMaps(t.maps);
    await tick();
    expect(t.loads).toHaveLength(1);
    fail = false;
    now += 60_000; // past any backoff
    swapSdfMaps(t.maps);
    await vi.waitFor(() => expect(t.compiled).toHaveLength(1));
    expect(t.loads).toHaveLength(2);
  });

  it('an auto-load that collided with device loss is retried once the device is back', async () => {
    let now = 0;
    let device: GPUDevice | null = null;
    const lost = {} as GPUDevice;
    const t = setup({
      now: () => now,
      compile: compiledOk,
      device: () => device,
      // while the host recovers, acquire hands out the lost device (user-fragment.ts)
      acquire: async () => lost,
    });
    syncSdfMaps(t.maps, ['a.glsl']);
    await vi.waitFor(() => expect(t.compiled).toHaveLength(1));
    await tick();
    await tick();
    swapSdfMaps(t.maps); // still recovering: no retry
    await tick();
    expect(t.loads).toHaveLength(1);
    device = {
      createShaderModule: () => {
        throw new Error('fake device');
      },
    } as unknown as GPUDevice;
    now += 60_000;
    swapSdfMaps(t.maps);
    await vi.waitFor(() => expect(t.loads).toHaveLength(2));
    await vi.waitFor(() => expect(t.compiled).toHaveLength(2));
  });

  it('a compile failure is not retried (the user edits the file)', async () => {
    let now = 0;
    const t = setup({ now: () => now });
    syncSdfMaps(t.maps, ['a.glsl']);
    await vi.waitFor(() => expect(t.compiled).toHaveLength(1));
    await tick();
    now += 60_000;
    swapSdfMaps(t.maps);
    syncSdfMaps(t.maps, ['a.glsl']);
    await tick();
    expect(t.loads).toHaveLength(1);
  });
});

describe('SDF map slots over several scenes (RD1 M2)', () => {
  const scene = (name: string, n = MAX_SDF_MAP_FILES) =>
    Array.from({ length: n }, (_, i) => `${name}${i}.glsl`);
  const loaded = (t: ReturnType<typeof setup>) => statsSdfMaps(t.maps).files.map((f) => f.file);
  const settled = (t: ReturnType<typeof setup>, files: string[]) =>
    vi.waitFor(() => expect(pendingSdfMaps(t.maps, files)).toEqual([]));

  it('a new scene gets the slots of files nothing uses; a freed file is read again', async () => {
    const released: string[] = [];
    const t = setup({ released });
    const [a, b] = [scene('a'), scene('b', 3)];
    syncSdfMaps(t.maps, a);
    await settled(t, a);
    syncSdfMaps(t.maps, [...b, 'a0.glsl']);
    expect(pendingSdfMaps(t.maps, b)).toEqual(b); // an export waits for them
    await settled(t, b);
    expect(loaded(t)).toEqual(expect.arrayContaining([...b, 'a0.glsl']));
    expect(loaded(t)).toHaveLength(MAX_SDF_MAP_FILES);
    expect(released).toEqual(['sdf.a1', 'sdf.a2', 'sdf.a3']);
    expect(statsSdfMaps(t.maps).overLimit).toEqual([]);
    const reads = t.compiled.filter((r) => r.sketchPath === 'sdf/a1.glsl').length;
    syncSdfMaps(t.maps, a);
    await settled(t, a);
    expect(t.compiled.filter((r) => r.sketchPath === 'sdf/a1.glsl')).toHaveLength(reads + 1);
    expect(loaded(t).sort()).toEqual([...a].sort());
  });

  it('a slot with a text that is not on disk stays; when all have one the file is refused', async () => {
    const applied = new Map<string, string>();
    const t = setup({ applied, disk: () => 'saved' });
    const a = scene('a');
    for (const f of a) {
      const id = `sdf.${f.slice(0, -5)}`;
      applied.set(id, 'not saved');
      await applySdfMaps(t.maps, id, 'not saved');
    }
    syncSdfMaps(t.maps, ['new.glsl']);
    await settled(t, ['new.glsl']);
    expect(loaded(t)).toEqual(a);
    expect(statsSdfMaps(t.maps).overLimit).toEqual(['new.glsl']);
    expect(t.lists.get('sdf.new')?.[0]?.message).toMatch(/too many SDF map files/);
    await expect(applySdfMaps(t.maps, 'sdf.new', 'x')).rejects.toThrow(/too many SDF map files/);
    // later scene changes that keep the same files read nothing again
    const reads = t.loads.length;
    for (let i = 0; i < 5; i++) syncSdfMaps(t.maps, ['new.glsl']);
    await tick();
    expect(t.loads).toHaveLength(reads);
    // the refusal goes with the reference
    syncSdfMaps(t.maps, []);
    expect(statsSdfMaps(t.maps).overLimit).toEqual([]);
    expect(t.lists.get('sdf.new')).toEqual([]);
  });

  it('a failed edit nobody saved also keeps its slot; the saved one next to it goes', async () => {
    const applied = new Map<string, string>();
    const t = setup({ applied, disk: () => 'saved' });
    for (const f of scene('a')) {
      const id = `sdf.${f.slice(0, -5)}`;
      applied.set(id, 'saved');
      await applySdfMaps(t.maps, id, f === 'a0.glsl' ? 'broken draft' : 'saved');
    }
    const o = await applySdfMaps(t.maps, 'sdf.new', 'x');
    expect(o?.status).toBe('compile-failed');
    expect(loaded(t)).toContain('a0.glsl');
    expect(loaded(t)).not.toContain('a1.glsl');
  });

  it('a slot whose compile runs is not taken; the file gets one when it ended', async () => {
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    const t = setup({ loadGate: () => gate });
    const a = scene('a');
    syncSdfMaps(t.maps, a);
    await tick();
    syncSdfMaps(t.maps, ['new.glsl']);
    await tick();
    expect(loaded(t)).toEqual(a);
    expect(() => applySdfMaps(t.maps, 'sdf.other', 'x')).toThrow(/too many SDF map files/);
    open();
    await vi.waitFor(() => expect(loaded(t)).toContain('new.glsl'));
    await settled(t, ['new.glsl']);
    expect(statsSdfMaps(t.maps).overLimit).toEqual([]);
  });

  it('a file used again while its slot was looked at keeps it', async () => {
    let gate = Promise.resolve();
    const t = setup({ loadGate: () => gate });
    const a = scene('a');
    syncSdfMaps(t.maps, a);
    await settled(t, a);
    let open!: () => void;
    gate = new Promise<void>((r) => (open = r));
    syncSdfMaps(t.maps, [...a.slice(1), 'new.glsl']); // a0 is the only one to give up
    await tick();
    syncSdfMaps(t.maps, a);
    open();
    await tick();
    await tick();
    expect(loaded(t)).toEqual(a);
  });

  it('two applies of a new file keep their order', async () => {
    const t = setup();
    const a = scene('a');
    syncSdfMaps(t.maps, a);
    await settled(t, a);
    syncSdfMaps(t.maps, []);
    const both = [applySdfMaps(t.maps, 'sdf.new', 'one'), applySdfMaps(t.maps, 'sdf.new', 'two')];
    await Promise.all(both);
    const sent = t.compiled.filter((r) => r.sketchPath === 'sdf/new.glsl').map((r) => r.code);
    expect(sent).toEqual(['one', 'two']);
    expect(loaded(t)).toHaveLength(MAX_SDF_MAP_FILES);
  });
});
