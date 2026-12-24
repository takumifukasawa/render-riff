/**
 * Fixture data for the design reference page's screens (UI07): the REAL panels get their state
 * from the stores they already read (the editor scene, the engine client's event cache, the
 * console log, the frame debugger store, `window.api`), so the page fills those stores with fixed
 * data instead of drawing copies. Everything is fixed (ids by name, times, numbers), so a screen
 * looks the same on every run. UI08's layout checks inject their own text through the same
 * functions (`longName`, `fixtureScene`, `consoleFixture`).
 */
import type { CapturePass, GraphCapture } from '@render-riff/render-graph';
import { defaultScene, findByPrimary, type Scene } from '@render-riff/scene';
import type { FolderListing } from '../../../shared/folder-browse';
import type { PreloadApi } from '../../../shared/preload-api';
import type { ProjectTreeListing } from '../../../shared/project-tree';
import { appendConsoleLog, clearConsoleLog, getConsoleLog } from '../console/console-log';
import { getFrameDebugger } from '../frame-debugger/store';
import { captureFrameDebugger } from '../frame-debugger/store';
import { setEngineClient } from '../host/engine-client';
import type { EngineHud } from '../host/protocol';
import {
  createEngineClient,
  createEngineEndpoint,
  createInProcessPorts,
  type EngineEndpoint,
} from '../host/transport';
import { bootEditorScene, getEditorScene } from '../scene/scene-boot';
import { addEntity, renameEntity } from '../scene/scene-edits';
import { createEditorScene } from '../scene/scene-store';

/** A name long enough to need an ellipsis in any slot (UI08 injects it into every screen). */
export const LONG_NAME =
  'A very long actor name that does not fit in any slot of the editor and must truncate';
/** Japanese text (the bundled Noto Sans JP face; UI08 injects it too). */
export const JAPANESE_NAME = 'メインカメラ（長い名前のテスト用アクター）';

export type SceneFixtureOptions = {
  /** Replaces the names of the added actors (UI08: empty / long / Japanese). */
  names?: Partial<Record<'cube' | 'sdf' | 'point' | 'spot' | 'group' | 'child', string>>;
};

export type SceneFixtureIds = {
  cube: string;
  sdf: string;
  point: string;
  spot: string;
  group: string;
  child: string;
  /** Ids of the default scene's actors, by role. */
  sun: string;
  camera: string;
  particles: string;
  post: string;
  grid: string;
};

/** The fixture scene: the default scene plus one of each common actor, nested under a group. */
export function fixtureScene(opts: SceneFixtureOptions = {}): {
  scene: Scene;
  ids: SceneFixtureIds;
} {
  const store = createEditorScene('fixture', defaultScene());
  const add = (kind: string, parent: string | null, name?: string): string => {
    const id = addEntity(store, kind, parent);
    if (!id) throw new Error(`design-ref fixture: cannot add ${kind}`);
    if (name) renameEntity(store, id, name);
    return id;
  };
  const n = opts.names ?? {};
  const group = add('empty', null, n.group ?? 'Stage');
  const child = add('cube', group, n.child ?? 'Pillar');
  const cube = add('cube', null, n.cube);
  const sdf = add('sdf', null, n.sdf);
  const point = add('point-light', null, n.point);
  const spot = add('spot-light', null, n.spot);
  const byType = (type: string) => findByPrimary(store.doc.scene, type)[0]!.entity.id;
  return {
    scene: store.doc.scene,
    ids: {
      cube,
      sdf,
      point,
      spot,
      group,
      child,
      sun: findByPrimary(store.doc.scene, 'light').find((x) => x.sub === 'directional')!.entity.id,
      camera: byType('camera'),
      particles: byType('particles'),
      post: byType('postProcess'),
      grid: byType('grid'),
    },
  };
}

let engine: EngineEndpoint | null = null;

/** The fake engine side: `emit` an event and the panels' `useEngineEvent` see it. */
export function fixtureEngine(): EngineEndpoint {
  if (engine) return engine;
  const [uiPort, enginePort] = createInProcessPorts();
  setEngineClient(createEngineClient(uiPort));
  engine = createEngineEndpoint();
  engine.connect(enginePort);
  return engine;
}

/** Fixed Console lines (times are fixed: the panel prints them). */
export function consoleFixture(
  lines: {
    level: 'info' | 'warn' | 'error';
    source: 'engine' | 'file' | 'capture' | 'compiler' | 'scene';
    message: string;
  }[],
): void {
  const log = getConsoleLog();
  clearConsoleLog(log);
  const t0 = Date.UTC(2026, 0, 2, 3, 4, 5);
  lines.forEach((l, i) => appendConsoleLog(log, l as never, t0 + i * 1000));
}

/** Text injected into the project tree (UI08): the project name and one file name; '' = as shipped. */
let treeText = '';
export const setTreeText = (t: string): void => {
  treeText = t;
};
const treeListing = (): ProjectTreeListing =>
  treeText
    ? {
        ...TREE_FIXTURE,
        projectName: treeText,
        entries: TREE_FIXTURE.entries.map((e) =>
          e.path === 'scenes/second.scene.json'
            ? { ...e, path: `scenes/${treeText}.scene.json` }
            : e,
        ),
      }
    : TREE_FIXTURE;

export const TREE_FIXTURE: ProjectTreeListing = {
  projectName: 'Fixture project',
  truncated: false,
  entries: [
    { path: 'scenes', kind: 'dir', bytes: 0, mtimeMs: 1_700_000_000_000 },
    { path: 'scenes/main.scene.json', kind: 'file', bytes: 4096, mtimeMs: 1_700_000_100_000 },
    { path: 'scenes/second.scene.json', kind: 'file', bytes: 2048, mtimeMs: 1_700_000_200_000 },
    { path: 'functions', kind: 'dir', bytes: 0, mtimeMs: 1_700_000_000_000 },
    { path: 'functions/acceleration.glsl', kind: 'file', bytes: 812, mtimeMs: 1_700_000_300_000 },
    { path: 'looks', kind: 'dir', bytes: 0, mtimeMs: 1_700_000_000_000 },
    { path: 'looks/warm.cube', kind: 'file', bytes: 9000, mtimeMs: 1_700_000_400_000 },
    { path: 'sdf', kind: 'dir', bytes: 0, mtimeMs: 1_700_000_000_000 },
    { path: 'sdf/rock.sdf3d', kind: 'file', bytes: 120_000, mtimeMs: 1_700_000_500_000 },
    { path: 'project.json', kind: 'file', bytes: 300, mtimeMs: 1_700_000_600_000 },
  ],
};

/** Text injected into the folder picker (UI08): a folder name and the current folder's name. */
let folderText = '';
export const setFolderText = (t: string): void => {
  folderText = t;
};
const folderListing = (path: string): FolderListing => {
  const base = FOLDERS[path] ?? FOLDERS[FOLDER_START]!;
  return folderText
    ? {
        ...base,
        entries: base.entries.map((e, i) => (i === 1 ? { ...e, name: folderText } : e)),
      }
    : base;
};

const FOLDERS: Record<string, FolderListing> = {
  '/work/Projects': {
    path: '/work/Projects',
    parent: '/work',
    project: false,
    truncated: null,
    entries: [
      { name: 'club-night', project: true, link: false },
      { name: 'experiments', project: false, link: false },
      { name: 'linked-assets', project: false, link: true },
      { name: 'stage-visuals', project: true, link: false },
    ],
  },
};
export const FOLDER_START = '/work/Projects';

/** `window.api` pieces the screens read; nothing else of the preload exists on this page. */
function installApi(): void {
  const api: Partial<PreloadApi> = {
    assets: { listTree: async () => treeListing() } as never,
    project: {
      browse: {
        list: async (path: string) => ({
          ok: true as const,
          listing: folderListing(path),
        }),
        create: async (parent: string, name: string) => ({
          ok: true as const,
          path: `${parent}/${name}`,
        }),
      },
    } as never,
    chrome: {
      minimize: async () => {},
      toggleMaximize: async () => {},
      close: async () => {},
      isMaximized: async () => false,
      menuModel: async () => [
        { label: 'File', entries: [{ label: 'New Project...' }, { label: 'Open Project...' }] },
        { label: 'Edit', entries: [{ label: 'Undo' }, { label: 'Redo' }] },
        { label: 'View', entries: [{ label: 'Layout' }] },
        { label: 'Window', entries: [{ label: 'Minimize' }] },
      ],
      runMenu: async () => false,
      onMaximizedChanged: () => () => {},
    } as never,
  };
  (window as unknown as { api?: Partial<PreloadApi> }).api = api;
}

/** Text injected as a pass name of the capture (UI08); '' = as shipped. */
let passText = '';
export const setPassText = (t: string): void => {
  passText = t;
};
let frameDebugger: ReturnType<typeof getFrameDebugger> | null = null;
/** Re-captures the fixture frame (a changed pass name). */
export async function recapture(): Promise<void> {
  if (frameDebugger) await captureFrameDebugger(frameDebugger);
}

/** One frame capture of a small graph (passes, reads / writes, counters). */
export function captureFixture(): GraphCapture {
  const counters = {
    renderPasses: 1,
    computePasses: 0,
    draws: 3,
    drawsIndexed: 2,
    drawsIndirect: 0,
    instances: 3,
    vertices: 36,
    dispatches: 0,
    dispatchesIndirect: 0,
    workgroups: 0,
    bundles: 0,
    copies: 0,
  };
  const pass = (index: number, name: string, queue: string, gpuMs: number): CapturePass => ({
    index,
    name,
    queue,
    phases: ['encode'],
    gpuMs,
    gpuMsRaw: gpuMs,
    cpuMs: 0.12,
    reads:
      index === 0
        ? []
        : [
            {
              name: 'scene-color',
              kind: 'texture',
              format: 'rgba16float',
              width: 960,
              height: 540,
            },
          ],
    writes: [
      {
        name: index === 2 ? 'output' : 'scene-color',
        kind: 'texture',
        format: 'rgba16float',
        width: 960,
        height: 540,
      },
    ],
    counters,
    pipelines: [],
    attachments: [],
    source: null,
    snapshots: [],
  });
  return {
    view: 'game',
    frameIndex: 1200,
    time: 20,
    renderSize: { width: 960, height: 540 },
    queues: ['main'],
    passes: [
      pass(0, 'gbuffer', 'main', 0.42),
      pass(1, passText || 'lighting', 'main', 0.31),
      pass(2, 'post', 'main', 0.18),
    ],
    snapshots: [],
    skipped: [],
    bytes: 0,
    maxBytes: 33_554_432,
    snapshotHeight: 128,
    stats: { frameSpanMs: 1.2, baselineSpanMs: 1.1, executeMs: 0.5, readbackMs: 0.4 },
  };
}

/** The MIDI state of the Show deck; UI08 injects a device name. */
export function emitMidi(deviceName: string): void {
  fixtureEngine().emit({
    type: 'midi.state',
    status: 'ready',
    devices: [{ id: 'd1', name: deviceName || 'Fixture Controller' }],
    mapping: [{ channel: 0, cc: 21 }, null, { channel: 0, cc: 23 }],
    learning: null,
    slots: [0.25, 0.5, 0.75],
  } as never);
}

/**
 * A fixed engine HUD for the Header's failure chips (UI10): `failed` names the disabled passes
 * ('' = none: then only "Last good not restored" shows). Passed to `<Header hud>`; nothing is
 * emitted, so the other screens keep their no-HUD look.
 */
export function hudFixture(failed: string): EngineHud {
  return {
    fps: 60,
    frames: 3600,
    particleCount: 0,
    computeRevision: null,
    host: {
      ticks: 3600,
      rendered: 3600,
      skipped: 0,
      steps: 3600,
      droppedSteps: 0,
      divisor: 1,
      fixedDt: 1 / 60,
      render: {} as never,
      recovery: { state: 'idle', count: 0, lastMs: null, lastReason: null } as never,
      panic: 'off',
      postFallback: false,
      failedPasses: failed ? [failed] : [],
      skippedPasses: [],
      viewFrames: {},
      timings: {} as never,
      time: 0,
    },
    post: {},
    lastGood: { state: 'skipped', skipped: ['functions/acceleration.glsl'] },
    reseeds: 0,
  };
}

export type Fixtures = { ids: SceneFixtureIds };
let fixtureIds: SceneFixtureIds | null = null;
/** The fixture ids once `installFixtures()` has run. */
export const getFixtureIds = (): SceneFixtureIds => {
  if (!fixtureIds) throw new Error('design-ref fixtures are not installed');
  return fixtureIds;
};
let installed: Promise<Fixtures> | null = null;

/** Fills the stores once per page (idempotent): scene, engine client, window.api, console, frame debugger. */
export function installFixtures(): Promise<Fixtures> {
  installed ??= (async () => {
    installApi();
    fixtureEngine();
    const { scene, ids } = fixtureScene();
    await bootEditorScene({
      api: {
        load: async (name: string) => ({ name, scene, origin: 'file' as const }),
        save: async () => ({}),
        onFlush: () => () => {},
        list: async () => ['main', 'second'],
        openName: async () => ({ name: 'main' }),
        remember: async () => {},
        create: async () => {},
      },
      client: (await import('../host/engine-client')).getEngineClient(),
      onLink: () => {},
      name: 'main',
    });
    void getEditorScene();
    consoleFixture([
      { level: 'info', source: 'engine', message: 'Engine ready: 960x540, 60 fps' },
      { level: 'warn', source: 'file', message: 'scene main: unknown field "legacy" ignored' },
      {
        level: 'error',
        source: 'compiler',
        message: 'functions/acceleration.glsl:4: undeclared identifier vel',
      },
    ]);
    const fd = getFrameDebugger(
      async () => captureFixture(),
      () => 0,
    );
    frameDebugger = fd;
    await captureFrameDebugger(fd);
    emitMidi('');
    fixtureIds = ids;
    return { ids };
  })();
  return installed;
}
