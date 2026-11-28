import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_SDF_MAP_GLSL } from '@render-riff/render-graph/standard';
import type { CompileResult } from '@render-riff/shader-compiler-wasm/types';
import type { CompileRequest, CompileResponse } from '../../../shared/compiler-protocol';
import type { SketchApi } from '../../../shared/preload-api';
import {
  applySdfMaps,
  createSdfMaps,
  disposeSdfMaps,
  statsSdfMaps,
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

function setup(o: { ready?: Promise<void>; has?: Set<string> } = {}) {
  const compiled: CompileRequest[] = [];
  const loads: [string, string | undefined, string | undefined][] = [];
  const sketch: SketchApi = {
    load: async (name, file, fallback) => {
      loads.push([name, file, fallback]);
      return `// ${file}\nfloat map(vec3 p) { return length(p) - 0.5; }\n`;
    },
    save: async () => {},
    onExternalChange: () => () => {},
  };
  const diags: string[] = [];
  const d: SdfMapsDeps = {
    device: () => null,
    acquire: () => new Promise(() => {}),
    compile: async (req) => {
      compiled.push(req);
      return failed(req);
    },
    onDiagnostics: (id) => diags.push(id),
    sketch,
    ready: () => o.ready ?? Promise.resolve(),
    hasSource: (id) => o.has?.has(id) ?? false,
  };
  return { maps: createSdfMaps(d), compiled, loads, diags };
}

describe('engine-side SDF map files (T416)', () => {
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
