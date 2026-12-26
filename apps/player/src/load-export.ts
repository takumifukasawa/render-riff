/**
 * F6-6: everything the player reads before it starts: `export.json`, the scene (validated against
 * the app's registry), its timeline files, the shader table and (M4X) the images of the materials,
 * so that the first frame has them. A file that cannot be read is a
 * `fetch` failure naming the path (failures.ts); a file that is not what it should be is a
 * `bad-file` text naming the path.
 */
import { SCENE_FILE_KIND, validateScene, type Scene } from '@render-riff/scene';
import { parseTimelineFile } from '@render-riff/timeline';
import { FREE_PARTICLES_EFFECT_ID, checkEffectDoc } from '@render-riff/vfx';
import {
  loadFreeModules,
  type FreeLaneRun,
} from '../../desktop/src/renderer/src/host/free-particles-source';
import { moduleCompilerOf } from '../../desktop/src/renderer/src/stage3/vfx/module-files';
import { appSceneRegistry } from '../../desktop/src/renderer/src/scene/app-registry';
import { EXPORT_MANIFEST_FILE } from '../../desktop/src/shared/export/manifest';
import { EXPORT_SHADERS_FILE } from '../../desktop/src/shared/export/shader-table';
import type { TimelineFileEntry } from '../../desktop/src/shared/timeline-files';
import {
  fetchFolderJson,
  fetchFolderText,
  isFolderFetchError,
  parsePlayerManifest,
  type FetchLike,
  type PlayerManifest,
} from './export-folder';
import type { PlayerFailure } from './failures';
import { loadFolderImages, type FolderImages } from './folder-images';
import {
  createTableCompiler,
  parseShaderTable,
  type ShaderTable,
  type TableCompiler,
} from './shader-compiler';

export type LoadedExport = {
  manifest: PlayerManifest;
  scene: Scene;
  timelines: TimelineFileEntry[];
  table: ShaderTable;
  /** FU4: the project's `vfx/freeParticles.vfx.json`; null = not exported (the shipped one plays). */
  freeEffect: FreeEffectFile | null;
  images: FolderImages;
};

/** The exported free-particles effect, or why it cannot run (the shipped one plays then). */
export type FreeEffectFile = FreeLaneRun | { problem: string };

const FREE_EFFECT_PATH = `vfx/${FREE_PARTICLES_EFFECT_ID}.vfx.json`;

export type LoadFailure = { failure: PlayerFailure } | { text: string };

const TIMELINE_RE = /^timelines\/(.+)\.timeline\.json$/;

/** The export's manifest only (read first: the GPU check needs its limits). */
export async function loadManifest(
  base: string,
  f: FetchLike,
): Promise<{ ok: true; manifest: PlayerManifest } | { ok: false; error: LoadFailure }> {
  try {
    const m = parsePlayerManifest(await fetchFolderJson(base, EXPORT_MANIFEST_FILE, f));
    return m.ok ? m : { ok: false, error: { text: m.reason } };
  } catch (e) {
    return { ok: false, error: asFailure(e) };
  }
}

export async function loadExport(
  base: string,
  manifest: PlayerManifest,
  f: FetchLike,
  /** Dev record mode: no table is read, this compiler answers. */
  o: { compiler?: Pick<TableCompiler, 'compile'> } = {},
): Promise<{ ok: true; loaded: LoadedExport } | { ok: false; error: LoadFailure }> {
  try {
    const scenePath = `scenes/${manifest.scene}.scene.json`;
    const v = validateScene(sceneOf(await fetchFolderJson(base, scenePath, f)), appSceneRegistry);
    if (!v.ok) return { ok: false, error: { text: `${scenePath}: ${v.problem}` } };
    const timelines: TimelineFileEntry[] = [];
    for (const file of manifest.files) {
      const name = TIMELINE_RE.exec(file.path)?.[1];
      if (file.kind !== 'timeline' || name === undefined) continue;
      const t = parseTimelineFile(await fetchFolderText(base, file.path, f), file.path);
      timelines.push(
        t.ok
          ? { name, status: 'ok', timeline: t.timeline, rev: 1 }
          : { name, status: 'bad', problems: t.errors.map((x) => x.message), kept: false, rev: 1 },
      );
    }
    const table = o.compiler
      ? {}
      : parseShaderTable(await fetchFolderJson(base, EXPORT_SHADERS_FILE, f));
    if (!table)
      return { ok: false, error: { text: `${EXPORT_SHADERS_FILE} is not a shader table` } };
    // a shader the table lacks is one of the problem's lines
    const compiler = o.compiler ?? createTableCompiler(table, () => {});
    const freeEffect = await loadFreeEffect(base, manifest, f, compiler);
    const images = await loadFolderImages(base, manifest, f);
    return { ok: true, loaded: { manifest, scene: v.scene, timelines, table, freeEffect, images } };
  } catch (e) {
    return { ok: false, error: asFailure(e) };
  }
}

/**
 * FU4: read and check the exported free-particles effect as the app's lanes do. Its acceleration
 * is not compiled: it is checked here with the built-in one (the exported acceleration text is
 * applied on this effect afterwards, free-lane.ts). VX1c: its other module files and its `{expr}`
 * params come from the shader table.
 */
async function loadFreeEffect(
  base: string,
  manifest: PlayerManifest,
  f: FetchLike,
  compiler: Pick<TableCompiler, 'compile'>,
): Promise<FreeEffectFile | null> {
  if (!manifest.files.some((x) => x.path === FREE_EFFECT_PATH)) return null;
  const text = await fetchFolderText(base, FREE_EFFECT_PATH, f);
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch (e) {
    return { problem: `${FREE_EFFECT_PATH} is not JSON (${String(e)})` };
  }
  const { modules, errors } = await loadFreeModules(
    doc,
    (path) => fetchFolderText(base, `vfx/${path}`, f),
    moduleCompilerOf((req) => compiler.compile(req))!,
  );
  const r = checkEffectDoc(FREE_PARTICLES_EFFECT_ID, doc, modules);
  return r.ok ? { def: r.def, modules } : { problem: [...errors, ...r.errors].join('; ') };
}

/**
 * F6-8: the export copies the project's scene file as it is, and that file is an envelope
 * (`{kind: 'render-riff.scene', version, scene}`, packages/scene `serializeSceneFile`); the
 * exporter refuses a file of an older scene version, so nothing is migrated here.
 */
function sceneOf(raw: unknown): unknown {
  const o = raw as { kind?: unknown; scene?: unknown } | null;
  return typeof o === 'object' && o !== null && o.kind === SCENE_FILE_KIND ? o.scene : raw;
}

const fileProtocol = (): boolean =>
  typeof location !== 'undefined' && location.protocol === 'file:';

function asFailure(e: unknown): LoadFailure {
  if (isFolderFetchError(e))
    return {
      failure: {
        kind: 'fetch',
        path: e.path,
        ...(e.status ? { status: e.status } : {}),
        ...(fileProtocol() ? { fileProtocol: true } : {}),
      },
    };
  return { text: e instanceof Error ? e.message : String(e) };
}
