// M2b-3: a timeline over an exported material file. The player's own start (startEngineService with
// the web parts and the table compiler, the exported scene and timeline sent by the player editor):
// a key on ONE channel of a declared vec3 keeps the other two of the file.
// M3a: a param track drives the material itself (`material.teal.<param>`), as in the app.
import { expect, it, vi } from 'vitest';
import { resolveMeshMaterial, type Scene } from '@render-riff/scene';
import { rot, roleDataOf, testEntity } from '@render-riff/scene/src/test-builders';
import { loadShaderCompiler } from '@render-riff/shader-compiler-wasm';
import { createTimelineAsset, type TimelineAsset } from '@render-riff/timeline';
import { getEngine } from '../../desktop/src/renderer/src/engine';
import { startEngineService } from '../../desktop/src/renderer/src/host/engine-service';
import {
  createCompileRecord,
  recordingCompile,
  shaderTableOf,
} from '../../desktop/src/renderer/src/host/engine-service/compile-record';
import { createRenderHost, type HostFrame } from '../../desktop/src/renderer/src/host/render-host';
import { createOutputSurfaces } from '../../desktop/src/renderer/src/host/surfaces';
import {
  createEngineClient,
  createEngineEndpoint,
  createInProcessPorts,
} from '../../desktop/src/renderer/src/host/transport';
import { appSceneRegistry } from '../../desktop/src/renderer/src/scene/app-registry';
import { createCompileService } from '../../desktop/src/utility/compile-service';
import { createPlayerEditor } from './editor-port';
import { createTableCompiler, parseShaderTable } from './shader-compiler';
import { createWebParts } from './web-parts';

const TINT = `/* rr-material
{"params": {"tint": {"type": "vec3", "default": [1, 0, 0], "doc": "Albedo."}}}
*/
Surface surface(Surface s, vec3 tint) {
    s.albedo = tint;
    return s;
}
`;
const files: Record<string, string> = {
  'materials/teal.material.json': JSON.stringify({
    version: 1,
    id: 'teal',
    shader: 'tint.glsl',
    values: { tint: [0.2, 0.4, 0.6], roughness: 0.3 },
  }),
  'materials/tint.glsl': TINT,
};

/** `shaders.json` as the app writes it after the output compiled `TINT`. */
async function exportedTable() {
  const service = createCompileService(() => loadShaderCompiler());
  const rec = createCompileRecord();
  await recordingCompile(rec, async (r) => {
    const m = service.handle({ id: 1, fragmentId: r.fragmentId, code: r.code });
    if (m.type !== 'result') throw new Error(JSON.stringify(m));
    return {
      sketchPath: r.sketchPath,
      fragmentId: r.fragmentId,
      revision: r.revision,
      result: m.result,
      hostError: null,
      timing: { convertMs: 0, utilityRoundTripMs: 0, ipcRoundTripMs: 0 },
      wasmLoads: 1,
    };
  })({
    sketchPath: 'materials/tint.glsl',
    fragmentId: 'material.tint',
    code: TINT,
    revision: 1,
  });
  return parseShaderTable(JSON.parse(JSON.stringify(await shaderTableOf(rec))))!;
}

vi.stubGlobal('GPUBufferUsage', { VERTEX: 32, COPY_DST: 8, UNIFORM: 64, STORAGE: 128 });

const fakeDevice = {
  lost: new Promise(() => {}),
  features: new Set(),
  limits: {},
  queue: {},
  addEventListener: () => {},
  removeEventListener: () => {},
  pushErrorScope: () => {},
  popErrorScope: async () => null,
  createShaderModule: () => ({ getCompilationInfo: async () => ({ messages: [] }) }),
  createBindGroupLayout: () => ({}),
  createPipelineLayout: () => ({}),
  createRenderPipelineAsync: async () => ({}),
} as unknown as GPUDevice;
const gpu = {
  getPreferredCanvasFormat: () => 'bgra8unorm',
  requestAdapter: async () => ({
    features: new Set(),
    limits: {},
    info: {},
    requestDevice: async () => fakeDevice,
  }),
} as unknown as GPU;

const keys = (value: number) => [{ tick: 0, value, interpolation: 'linear' as const }];

function timeline(...tracks: TimelineAsset['tracks']): TimelineAsset {
  return { ...createTimelineAsset(24_000), tracks };
}
const PROPERTY_TRACK: TimelineAsset['tracks'][number] = {
  id: 'tint',
  kind: 'property',
  binding: 'Teal',
  clips: [
    {
      id: 'c',
      start: 0,
      duration: 24_000,
      curves: [{ component: 'mesh', property: 'params.tint', channel: 1, keys: keys(1) }],
    },
  ],
};
const paramTrack = (
  param: string,
  value: number,
  channel?: number,
): TimelineAsset['tracks'][number] => ({
  id: param,
  kind: 'param',
  param,
  clips: [
    {
      id: 'c',
      start: 0,
      duration: 24_000,
      curves: [{ ...(channel === undefined ? {} : { channel }), keys: keys(value) }],
    },
  ],
});

const scene = {
  version: 8,
  entities: [
    testEntity({
      id: 'teal',
      name: 'Teal',
      transform: { t: [0, 0, 0], r: rot(), s: [1, 1, 1] },
      role: 'mesh',
      sub: 'cube',
      data: { material: 'teal' },
    }),
    testEntity({
      id: 'director',
      name: 'Director',
      components: [
        {
          id: 'dir',
          type: 'timelineDirector',
          data: { timeline: 'tints', playOnAwake: true, wrap: 'hold' },
        },
      ],
    }),
  ],
} as Scene;

/** Plays `asset` over the exported scene until the mesh looks like `want`. */
async function playUntil(asset: TimelineAsset, want: object): Promise<void> {
  const parts = createWebParts(
    './',
    {
      scene: 'main',
      files: Object.keys(files).map((path) => ({ path, kind: 'material', hash: 'h', bytes: 1 })),
      resolution: '1080p',
      limits: {},
      functionFiles: {},
      scripts: [],
      fallback: null,
    },
    async (url) => {
      const text = files[url.replace('./', '')];
      return {
        ok: text !== undefined,
        status: text === undefined ? 404 : 200,
        text: async () => text!,
        arrayBuffer: async () => new ArrayBuffer(0),
      };
    },
  );
  const host = createRenderHost({ gpu, requestFrame: () => 0, cancelFrame: () => {} });
  const endpoint = createEngineEndpoint();
  const [editorPort, engineSide] = createInProcessPorts();
  const service = startEngineService({
    endpoint,
    host,
    engine: getEngine(),
    surfaces: createOutputSurfaces(),
    compiler: createTableCompiler(await exportedTable(), () => {}),
    sketch: parts.sketch,
    stage3Open: true,
    acquireDevice: true,
  });
  endpoint.connect(engineSide);
  const editor = createPlayerEditor({
    client: createEngineClient(editorPort),
    name: 'main',
    scene,
    timelines: [{ name: 'tints', status: 'ok', timeline: asset }],
    resolution: '1080p',
  });
  editor.start();
  editor.play();
  let time = 0;
  const frame = async () => {
    time += 1 / 60;
    const f = { time, dt: 1 / 60, steps: 1, fixedDt: 1 / 60 } as unknown as HostFrame;
    for (const c of [...host.clients]) c.frame(f);
    await new Promise((ok) => setTimeout(ok, 0));
  };
  /** The mesh's look as the packer resolves it from the scene the output draws. */
  const look = () => {
    const mesh = service.liveScene(service.scene).entities.find((e) => e.id === 'teal');
    const m = appSceneRegistry.materials?.of('teal');
    if (!mesh || !m?.values || !m.declaration) return null;
    const v = resolveMeshMaterial(roleDataOf(mesh), m.values, [], m.declaration);
    return {
      tint: v.user?.get('tint'),
      roughness: Math.round(v.roughness * 1e6) / 1e6,
      glow: v.emissiveIntensity,
    };
  };
  await vi.waitFor(async () => {
    await frame();
    expect(look()).toEqual(want);
  });
  editor.dispose();
}

it("a key on one channel of a declared vec3 keeps the exported file's other two", () =>
  playUntil(timeline(PROPERTY_TRACK), { tint: [0.2, 1, 0.6], roughness: 0.3, glow: 1 }));

it('M3a: param tracks drive a built-in and a declared value of the exported material', () =>
  playUntil(
    timeline(
      paramTrack('material.teal.roughness', 0.9),
      paramTrack('material.teal.tint', 1, 2),
      paramTrack('material.teal.emissiveIntensity', 4),
    ),
    { tint: [0.2, 0.4, 1], roughness: 0.9, glow: 4 },
  ));
