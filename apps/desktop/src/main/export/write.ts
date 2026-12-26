/**
 * F6-8 (plan f6-export): the web player export. `exportWebPlayer` reads the project through an
 * injected file system, builds the report (`export.check`: `dir` null, nothing is written) and,
 * given a folder and no problem, writes the folder (`export.run`, File > Export Web Player...).
 *
 * What is written: the project files of the manifest (F6-2: scene, timelines, effect files,
 * function GLSL, SDF maps, material files, their images, post passes, LUT, audio) as they are; the shipped effect files and default function
 * bodies the project lacks (the player reads without a fallback); `shaders.json` (the output's
 * table, F6-3); the scripts as JS (F6-5); the player's build (F6-7: `index.html`, `assets/`,
 * `rr/api/`); and `export.json` last (it lists every other file).
 *
 * Folder rules (plan "書き出し先のフォルダの安全"): never inside the project or the app data
 * folder; only a missing / empty folder or one holding a previous `export.json`; of a previous
 * export only the files its `export.json` lists are deleted, one by one (no recursive delete).
 * Everything is first written to a temp folder: a new target's is beside it
 * (`.<name>.rr-export.tmp`) and is renamed into place; an existing target's is inside it
 * (`.rr-export.tmp`, same volume, so no cross-device rename) and its files are moved in one by
 * one. A temp folder a stopped run left behind is emptied file by file on the next run. A problem
 * stops the export before anything is touched.
 *
 * Re-export (F6-R2): a transitional `export.json` listing the old and the new files goes in first,
 * then the new files, then the old files the new export lacks are deleted, then the final
 * `export.json`. A run stopped anywhere leaves a folder the next export accepts (every file in it
 * is listed) and the old `index.html` keeps its files until the new one is in. Where the folder
 * ignores case, a file renamed in case only is one file, not an old and a new one (path-case.ts).
 *
 * Every file is read once (F6-R2): the hash in `export.json` is of the bytes that are written.
 * Audio and images are copied (they can be large) and the copy is hashed again; a mismatch stops the write.
 * Links are never followed in the target: a link in it is a folder problem, and each folder and
 * file is checked again right before a move.
 */
import { createHash } from 'node:crypto';
import { basename, dirname, join, posix } from 'node:path';
import {
  FREE_PARTICLES_EFFECT_ID,
  POST_DIR,
  WEBGPU_PLAYER_PROFILE,
  parsePostFile,
  postIdOfFile,
  sceneFit,
  type FitProblem,
  type PostFile,
} from '@render-riff/features';
import {
  MATERIALS_DIR,
  materialFileName,
  parseMaterialFile,
  parseSceneFile,
  sceneMaterialIds,
  type MaterialFile,
  type Scene,
  type SceneRegistry,
} from '@render-riff/scene';
import { parseTimelineFile, type TimelineAsset } from '@render-riff/timeline';
import {
  EXPORT_MANIFEST_FILE,
  buildExportManifest,
  checkExportFolder,
  planExportWrite,
  relativePathProblem,
  secretsIn,
  serializeExportJson,
  type ExportFileKind,
  type ExportJson,
  type ExportProblem,
  type FileInfo,
} from '../../shared/export/manifest';
import type { ExportReport, ExportWindowInfo } from '../../shared/export/report';
import { scriptAssetWarnings } from '../../shared/export/script-names';
import { EXPORT_SHADERS_FILE, type ExportShaders } from '../../shared/export/shader-table';
import type { FunctionFiles } from '../../shared/function-files';
import { SCRIPTS_DIR, type ScriptModulesInfo } from '../../shared/scripts';
import { findFallback, withoutFallback } from './fallback';
import { ignoresCase, pathKey, respell } from './path-case';
import { exportedScriptPath, exportScripts } from './scripts';

/** The file system the export uses (main: node-fs.ts; tests: in memory). Absolute paths. */
export type ExportFs = {
  /**
   * Every file under `dir`, relative with `/`; null when `dir` does not exist. `project`: the
   * listing of a project folder (hidden names, `node_modules` and links are left out).
   */
  listFiles(dir: string, project: boolean): Promise<string[] | null>;
  readText(path: string): Promise<string>;
  /** The whole file (read once: hashed and written from the same bytes). */
  readBytes(path: string): Promise<Uint8Array>;
  /** sha256 (hex) and size of a file. */
  info(path: string): Promise<FileInfo>;
  writeFile(path: string, text: string): Promise<void>;
  writeBytes(path: string, bytes: Uint8Array): Promise<void>;
  /** `path` itself is a symbolic link (lstat; false when missing). */
  isLink(path: string): Promise<boolean>;
  copyFile(from: string, to: string): Promise<void>;
  /** Creates `path` and its missing parents. */
  mkdir(path: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  unlink(path: string): Promise<void>;
  /** Removes an EMPTY folder (fails otherwise). */
  rmdir(path: string): Promise<void>;
};

export type ExportDeps = {
  fs: ExportFs;
  projectDir: string;
  userDataDir: string;
  /** The player's build (`index.html`, `assets/`, `rr/api/`). */
  playerDir: string;
  registry: SceneRegistry;
  /** `project.json` `settings.functionFiles`. */
  functionFiles: () => Promise<FunctionFiles>;
  /** The modules the project's scripts may import (null: the scripts were never loaded). */
  modules: () => ScriptModulesInfo | null;
  /** MS1: the user declined to run this project's scripts on this machine. */
  scriptsDenied?: () => Promise<boolean>;
  /**
   * The folder check of the picker (export-target.ts: real path, name, project / app data,
   * empty or previous export); the resolved path is written to. Omitted: the lexical check only.
   */
  checkDir?: (dir: string) => Promise<{ ok: true; path: string } | { ok: false; reason: string }>;
  /**
   * The output's shader table now, asked right before the write: a table that moved since `info`
   * means the project changed during the export (shaders.json would not match the files).
   */
  shadersNow?: () => Promise<ExportShaders>;
  /** The report for `dir` (its folder problems included) without writing (the menu's confirm step). */
  dryRun?: boolean;
};

type Out = { path: string; kind: ExportFileKind; hash: string; bytes: number } & (
  { from: string } | { text: string } | { data: Uint8Array }
);

/** The temp folder inside an existing export folder (hidden; never listed in export.json). */
export const EXPORT_TMP_NAME = '.rr-export.tmp';
/** The temp folder beside a new export folder. */
export const exportTmpBeside = (dir: string): string =>
  join(dirname(dir), `.${basename(dir)}.rr-export.tmp`);
/** A listing without the temp folder of a stopped run. */
export const withoutExportTmp = (files: readonly string[]): string[] =>
  files.filter((p) => p !== EXPORT_TMP_NAME && !p.startsWith(`${EXPORT_TMP_NAME}/`));

const TIMELINE_RE = /^timelines\/(.+)\.timeline\.json$/;
const TEXT_KINDS: readonly ExportFileKind[] = [
  'scene',
  'timeline',
  'effect',
  'glsl',
  'sdf-map',
  'material',
  'post',
];
/** Never read into memory as a whole nor as text: hashed, copied and hashed again (copyVerified). */
const COPIED_KINDS: readonly ExportFileKind[] = ['audio', 'texture'];
const MB = 1024 * 1024;
/** Plan "容量と読み込み時間の目標". */
export const EXPORT_DATA_WARN_BYTES = 1 * MB;
export const EXPORT_AUDIO_FILE_WARN_BYTES = 100 * MB;
export const EXPORT_FOLDER_WARN_BYTES = 50 * MB;

const textInfo = (text: string): FileInfo => ({
  hash: createHash('sha256').update(text, 'utf8').digest('hex'),
  bytes: Buffer.byteLength(text, 'utf8'),
});
const bytesInfo = (data: Uint8Array): FileInfo => ({
  hash: createHash('sha256').update(data).digest('hex'),
  bytes: data.byteLength,
});
const utf8 = new TextDecoder();

/** Audio decodes to 32-bit float stereo at 48 kHz in the browser (plan "容量と読み込み時間の目標"). */
export const AUDIO_DECODE_BYTES_PER_SECOND = 48000 * 2 * 4;

/**
 * F6-R2 (plan "容量と読み込み時間の目標"): the decode memory of each exported audio file,
 * length × 48 kHz × 2 ch × 4 byte. The length is that of the longest timeline playing it (the
 * player decodes the whole file, so a longer file takes more).
 */
export function audioDecodeLines(
  audio: readonly string[],
  timelines: ReadonlyMap<string, { asset: TimelineAsset }>,
): string[] {
  const out: string[] = [];
  for (const path of audio) {
    let seconds = 0;
    for (const t of timelines.values())
      if (t.asset.audio?.file === path && t.asset.tickResolution > 0)
        seconds = Math.max(seconds, t.asset.duration / t.asset.tickResolution);
    if (seconds <= 0) continue;
    const mb = (seconds * AUDIO_DECODE_BYTES_PER_SECOND) / MB;
    out.push(
      `${path}: decoded into memory by the browser, at least ${mb.toFixed(1)} MB for the ${Math.round(seconds)} s timeline (length × 48 kHz × 2 ch × 4 byte)`,
    );
  }
  return out;
}

/** Copies a large file and hashes the copy: a file changed since it was hashed stops the export. */
export async function copyVerified(
  fs: Pick<ExportFs, 'copyFile' | 'info'>,
  from: string,
  to: string,
  expect: FileInfo,
  path: string,
): Promise<void> {
  await fs.copyFile(from, to);
  const got = await fs.info(to);
  if (got.hash !== expect.hash || got.bytes !== expect.bytes)
    throw new Error(`${path} changed during the export; run the export again`);
}

const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * What an effect file's stacks name (every `module` string): built-in module types, and custom
 * module files (`<name>.glsl`, a file beside the effect in `vfx/`). Undefined: not JSON. `skip`:
 * entries left out.
 */
export function effectModuleRefs(
  text: string,
  skip?: (entry: Record<string, unknown>) => boolean,
): { types: string[]; files: string[] } | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return undefined;
  }
  const types = new Set<string>();
  const files = new Set<string>();
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (typeof v === 'object' && v !== null) {
      const o = v as Record<string, unknown>;
      const m = o['module'];
      if (typeof m === 'string' && !skip?.(o)) (m.endsWith('.glsl') ? files : types).add(m);
      Object.values(o).forEach(walk);
    }
  };
  walk(raw);
  return { types: [...types], files: [...files] };
}

/** VX1c: the free particles' entry that runs the `free-particles.acceleration` text, not a file. */
const isFreeAcceleration = (e: Record<string, unknown>): boolean =>
  e['id'] === 'acceleration' && e['module'] === 'freeParticlesAcceleration.glsl';

/** The app modules (`known`) the scripts import. */
export function importedModules(sources: readonly string[], known: readonly string[]): string[] {
  const found = new Set<string>();
  const re = /(?:from\s*|import\s*\(\s*|import\s+)(['"])([^'"\n]+)\1/g;
  for (const s of sources)
    for (const m of s.matchAll(re)) if (known.includes(m[2]!)) found.add(m[2]!);
  return [...found].sort();
}

const fitElement = (p: FitProblem, scene: Scene): string => {
  const e = p.element;
  if (e.kind === 'plugin') return `plugin ${e.id}`;
  const ent = scene.entities.find((x) => x.id === e.entityId);
  return `entity "${ent?.name || e.entityId}"`;
};

function emptyReport(scene: string): ExportReport {
  return {
    ok: false,
    profile: WEBGPU_PLAYER_PROFILE.id,
    scene,
    problems: {
      scene: [],
      missing: [],
      refused: [],
      shaders: [],
      scripts: [],
      player: [],
      folder: null,
    },
    fit: [],
    warnings: [],
    notes: [],
    size: { files: 0, bytes: 0, playerBytes: 0, audioBytes: 0, textureBytes: 0, dataBytes: 0 },
    written: null,
  };
}

const stopped = (r: ExportReport): boolean => {
  const p = r.problems;
  return (
    p.scene.length +
      p.missing.length +
      p.refused.length +
      p.shaders.length +
      p.scripts.length +
      p.player.length >
      0 || p.folder !== null
  );
};

/**
 * The report of exporting the open scene, and the write when `dir` is given and nothing stops it.
 * Never throws for a problem of the project or the folder (they are in the report); an I/O error
 * while writing rejects after the temp folder is removed.
 */
export async function exportWebPlayer(
  deps: ExportDeps,
  info: ExportWindowInfo,
  dir: string | null,
): Promise<ExportReport> {
  const { fs, projectDir } = deps;
  const report = emptyReport(info.scene);
  const src = (path: string): string => join(projectDir, ...path.split('/'));

  if (relativePathProblem(`scenes/${info.scene}.scene.json`) !== null || info.scene.includes('/')) {
    report.problems.scene.push(`invalid scene name ${JSON.stringify(info.scene)}`);
    return report;
  }
  const listed = (await fs.listFiles(projectDir, true)) ?? [];
  const project = new Set(listed);
  /** Each project file is read once: what is parsed, hashed and written are the same bytes. */
  const read = new Map<string, Uint8Array>();
  const readOnce = async (path: string): Promise<Uint8Array> => {
    let b = read.get(path);
    if (b === undefined) read.set(path, (b = await fs.readBytes(src(path))));
    return b;
  };
  const readTextOnce = async (path: string): Promise<string> => utf8.decode(await readOnce(path));

  // ---- scene and timelines ----------------------------------------------------------------
  const scenePath = `scenes/${info.scene}.scene.json`;
  let scene: Scene | null = null;
  if (!project.has(scenePath)) report.problems.scene.push(`${scenePath}: not found in the project`);
  else {
    const r = parseSceneFile(await readTextOnce(scenePath), {}, scenePath);
    if (!r.ok) report.problems.scene.push(r.problem);
    else if (r.migratedFrom !== undefined)
      report.problems.scene.push(
        `${scenePath}: the file is an older scene version (${r.migratedFrom}); open and save it first`,
      );
    else scene = r.scene;
  }
  if (!scene) return report;

  const timelines = new Map<string, FileInfo & { asset: TimelineAsset }>();
  /** Files that are there and do not parse: path -> why. */
  const badFiles = new Map<string, string>();
  for (const path of listed) {
    const name = TIMELINE_RE.exec(path)?.[1];
    if (name === undefined || name.includes('/')) continue;
    const t = parseTimelineFile(await readTextOnce(path), path);
    if (t.ok) timelines.set(name, { ...bytesInfo(await readOnce(path)), asset: t.timeline });
    else badFiles.set(path, t.errors.map((e) => e.message).join('; '));
  }
  const materials = new Map<string, MaterialFile>();
  for (const id of sceneMaterialIds(scene.entities)) {
    const file = materialFileName(id);
    const path = `${MATERIALS_DIR}/${file}`;
    if (!project.has(path)) continue;
    const m = parseMaterialFile(file, await readTextOnce(path));
    if (m.ok) materials.set(id, m.file);
    else badFiles.set(path, m.error);
  }
  const postPasses = new Map<string, PostFile | null>();
  for (const path of listed) {
    if (!path.startsWith(`${POST_DIR}/`)) continue;
    const file = path.slice(POST_DIR.length + 1);
    const id = postIdOfFile(file);
    if (id === null) continue;
    const p = parsePostFile(file, await readTextOnce(path));
    postPasses.set(id, p.ok ? p.file : null);
    if (!p.ok) badFiles.set(path, p.error);
  }

  // ---- the manifest (two passes: which files, then their hash / size / text) ------------------
  const functionFiles = await deps.functionFiles();
  const functionDefaults = Object.fromEntries(info.settings.functions.map((f) => [f.id, f.path]));
  const builtinEffects = new Set(
    info.settings.effects.filter((e) => !project.has(e.path)).map((e) => e.id),
  );
  const sceneInfo = bytesInfo(await readOnce(scenePath));
  const input = (projectFiles: ReadonlyMap<string, FileInfo>, texts: ReadonlyMap<string, string>) =>
    buildExportManifest({
      profile: WEBGPU_PLAYER_PROFILE.id,
      scene: { ...sceneInfo, name: info.scene, doc: scene },
      timelines,
      materials,
      postPasses,
      projectFiles,
      builtinEffects,
      functionFiles,
      functionDefaults,
      texts,
    });
  const first = input(new Map(listed.map((p) => [p, { hash: '', bytes: 0 }])), new Map());
  const infos = new Map<string, FileInfo>();
  const texts = new Map<string, string>();
  // the shipped effects the project has a copy of are exported too (the player loads every lane)
  const effectCopies = info.settings.effects.filter(
    (e) => project.has(e.path) && !first.entries.some((x) => x.path === e.path),
  );
  for (const e of first.entries) {
    if (COPIED_KINDS.includes(e.kind)) infos.set(e.path, await fs.info(src(e.path)));
    else infos.set(e.path, bytesInfo(await readOnce(e.path)));
    if (TEXT_KINDS.includes(e.kind)) texts.set(e.path, await readTextOnce(e.path));
  }
  const manifest = input(infos, texts);
  report.problems.missing = manifest.missing.map((m) =>
    badFiles.has(m.path) ? { ...m, message: badFiles.get(m.path)! } : m,
  );
  // M4X: an image that is there and is none, as the output says
  for (const p of info.shaders.problems) {
    if (p.type !== 'image') continue;
    const element = `material "${p.material}"`;
    const known = report.problems.missing.some((m) => m.element === element && m.path === p.file);
    if (!known) report.problems.missing.push({ element, path: p.file, message: p.message });
  }
  report.problems.refused = [...manifest.refused];
  report.notes = [...manifest.notes].sort();

  const outs: Out[] = [];
  for (const e of manifest.entries) {
    const base = { path: e.path, kind: e.kind, hash: e.hash, bytes: e.bytes };
    if (COPIED_KINDS.includes(e.kind)) outs.push({ ...base, from: src(e.path) });
    else {
      const data = await readOnce(e.path);
      outs.push({ ...base, ...bytesInfo(data), data });
    }
  }
  const taken = new Set(outs.map((o) => o.path));
  const refuse = (p: ExportProblem) => report.problems.refused.push(p);
  /** A generated text: scanned for secrets and for this machine's folders before it is kept. */
  const addText = (path: string, kind: ExportFileKind, text: string, element: string): void => {
    if (taken.has(path)) {
      refuse({ element, path, message: 'a project file has the path of this generated file' });
      return;
    }
    const secrets = secretsIn(text);
    for (const s of secrets) refuse({ element, path, message: `contains a secret (${s})` });
    const local = [deps.projectDir, deps.userDataDir].some((d) => d !== '' && text.includes(d));
    if (local) refuse({ element, path, message: 'contains a folder path of this machine' });
    if (secrets.length > 0 || local) return;
    taken.add(path);
    outs.push({ path, kind, ...textInfo(text), text });
  };

  // ---- shipped effect files and default function bodies ----------------------------------------
  const effectTexts = new Map<string, string>();
  for (const e of info.settings.effects) {
    if (relativePathProblem(e.path) !== null) continue;
    if (!project.has(e.path)) {
      effectTexts.set(e.id, e.text);
      addText(e.path, 'effect', e.text, `effect ${e.id}`);
    } else {
      const text = texts.get(e.path) ?? (await readTextOnce(e.path));
      effectTexts.set(e.id, text);
      if (!effectCopies.includes(e)) continue;
      for (const s of secretsIn(text))
        refuse({ element: `effect ${e.id}`, path: e.path, message: `contains a secret (${s})` });
      taken.add(e.path);
      const data = await readOnce(e.path);
      outs.push({ path: e.path, kind: 'effect', ...bytesInfo(data), data });
    }
  }
  for (const f of info.settings.functions) {
    const path = functionFiles[f.id] ?? f.path;
    if (project.has(path) || f.defaultText === '' || relativePathProblem(path) !== null) continue;
    addText(path, 'glsl', f.defaultText, `function ${f.id}`);
  }

  // the custom module files the exported effect files name (`vfx/<name>.glsl`, read by the player)
  const freeEffectPath = `vfx/${FREE_PARTICLES_EFFECT_ID}.vfx.json`;
  const effectFiles = new Map<string, string>(effectTexts);
  for (const o of outs)
    if (o.kind === 'effect' && 'data' in o && texts.has(o.path))
      effectFiles.set(o.path, texts.get(o.path)!);
  for (const [effect, text] of effectFiles)
    for (const file of effectModuleRefs(
      text,
      effect === freeEffectPath ? isFreeAcceleration : undefined,
    )?.files ?? []) {
      const path = `vfx/${file}`;
      if (taken.has(path) || relativePathProblem(path) !== null) continue;
      if (!project.has(path)) {
        report.warnings.push(
          `effect ${effect}: its module file ${path} is not in the project; that module does not run`,
        );
        continue;
      }
      const data = await readOnce(path);
      for (const sec of secretsIn(utf8.decode(data)))
        refuse({ element: `effect ${effect}`, path, message: `contains a secret (${sec})` });
      taken.add(path);
      outs.push({ path, kind: 'glsl', ...bytesInfo(data), data });
    }

  // ---- shaders ---------------------------------------------------------------------------------
  report.problems.shaders = info.shaders.problems.flatMap((p) =>
    p.type === 'image'
      ? []
      : p.type === 'compile-failed'
        ? {
            element: `shader ${p.kind}/${p.id} (${p.source})`,
            message: [
              p.message,
              ...p.diagnostics.map((d) => {
                const line = (d as { line?: unknown }).line;
                return `${typeof line === 'number' ? `line ${line}: ` : ''}${d.message}`;
              }),
            ].join('; '),
          }
        : { element: `function ${p.functionId}`, message: p.message },
  );
  // the table holds what the output compiled: it must have compiled what the player will ask for
  // closed + check only: the export opens the view itself (F6-11), a check changes nothing
  const willOpen = !info.settings.stage3 && dir === null;
  if (willOpen)
    report.notes = [
      ...report.notes,
      'Stage 3 view is closed: the export will open it by itself, wait for the shader compiles and close it again',
    ].sort();
  else if (!info.settings.stage3)
    report.problems.shaders.push({
      element: 'the output',
      message:
        'the Stage 3 view is not open in the output, so its effect and field shaders are not compiled (the player always draws that view)',
    });
  if (info.settings.compiling > 0 && !willOpen)
    report.problems.shaders.push({
      element: 'the output',
      message: `${info.settings.compiling} shader compile(s) are still running: export again in a moment`,
    });
  addText(
    EXPORT_SHADERS_FILE,
    'shaders',
    `${JSON.stringify({ table: info.shaders.table, problems: [] })}\n`,
    'the shader table',
  );

  // ---- scripts ---------------------------------------------------------------------------------
  const scriptPaths = listed
    .filter((p) => p.startsWith(`${SCRIPTS_DIR}/`) && exportedScriptPath(p) !== null)
    .sort();
  const denied = scriptPaths.length > 0 && ((await deps.scriptsDenied?.()) ?? false);
  const scriptSources: { path: string; source: string }[] = [];
  for (const path of scriptPaths) scriptSources.push({ path, source: await readTextOnce(path) });
  const modules = deps.modules();
  if (denied)
    // MS1: what the user did not let run here would run in every browser that opens the page
    report.problems.scripts.push({
      element: SCRIPTS_DIR,
      message:
        'the project scripts are not trusted on this machine, so they are not exported; File > Run Project Scripts... asks again',
    });
  else if (scriptSources.length > 0 && modules === null)
    report.problems.scripts.push({
      element: SCRIPTS_DIR,
      message:
        'the project scripts have not been loaded in this session (File > Run Project Scripts...), so their imports cannot be checked',
    });
  else if (scriptSources.length > 0 && modules) {
    const js = new Map<string, string>();
    const r = await exportScripts({
      scripts: scriptSources,
      modules,
      write: (p, t) => void js.set(p, t),
    });
    report.problems.scripts = r.problems.map((d) => ({
      element: `${d.file}:${d.line}`,
      message: d.message,
    }));
    for (const [p, t] of js) addText(p, 'script', t, `script ${p}`);
  }

  // ---- the player ------------------------------------------------------------------------------
  const playerFiles = await fs.listFiles(deps.playerDir, false);
  if (playerFiles === null || !playerFiles.includes('index.html'))
    report.problems.player.push(
      "the web player's build is not in this app (development: npm run build -w @render-riff/player)",
    );
  else
    for (const p of [...playerFiles].sort()) {
      if (p === EXPORT_MANIFEST_FILE || taken.has(p)) {
        report.problems.player.push(`the project's ${p} collides with a file of the player`);
        continue;
      }
      const data = await fs.readBytes(join(deps.playerDir, ...p.split('/')));
      taken.add(p);
      outs.push({ path: p, kind: 'player', ...bytesInfo(data), data });
    }

  // ---- fit, sizes, warnings --------------------------------------------------------------------
  const known = modules ? [...Object.keys(modules.active), ...modules.inactive] : [];
  const fit = sceneFit(scene, WEBGPU_PLAYER_PROFILE, {
    registry: deps.registry,
    effectModules: (effect) => {
      const text = effectTexts.get(effect) ?? texts.get(`vfx/${effect}.vfx.json`);
      return text === undefined ? undefined : effectModuleRefs(text)?.types;
    },
    usedModules: importedModules(
      scriptSources.map((s) => s.source),
      known,
    ),
  });
  report.fit = fit.map((p) => ({
    element: fitElement(p, scene),
    degrade: p.degrade,
    message: p.message,
  }));
  outs.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const sum = (list: readonly Out[]) => list.reduce((n, o) => n + o.bytes, 0);
  const audio = outs.filter((o) => o.kind === 'audio');
  const images = outs.filter((o) => o.kind === 'texture');
  const player = outs.filter((o) => o.kind === 'player');
  report.size = {
    files: outs.length + 1,
    bytes: sum(outs),
    playerBytes: sum(player),
    audioBytes: sum(audio),
    textureBytes: sum(images),
    dataBytes: sum(outs) - sum(player) - sum(audio) - sum(images),
  };
  const mb = (n: number) => `${(n / MB).toFixed(1)} MB`;
  for (const a of audio) {
    if (/\.(ogg|flac)$/i.test(a.path))
      report.warnings.push(`${a.path}: not every browser decodes this format (wav / mp3 / m4a do)`);
    if (a.bytes > EXPORT_AUDIO_FILE_WARN_BYTES)
      report.warnings.push(`${a.path}: ${mb(a.bytes)}, above the 100 MB a static host may refuse`);
  }
  report.warnings.push(
    ...audioDecodeLines(
      audio.map((a) => a.path),
      timelines,
    ),
  );
  report.warnings.push(
    ...scriptAssetWarnings(
      scriptSources,
      listed.filter((p) => !taken.has(p) && exportedScriptPath(p) === null),
    ),
  );
  if (report.size.dataBytes > EXPORT_DATA_WARN_BYTES)
    report.warnings.push(
      `the scene data (scene, timelines, shaders, scripts) is ${mb(report.size.dataBytes)}, above the 1 MB target`,
    );
  if (report.size.bytes > EXPORT_FOLDER_WARN_BYTES)
    report.warnings.push(`the folder is ${mb(report.size.bytes)}, above the 50 MB target`);
  report.warnings.push(
    'the shader sources (GLSL and the compiled shaders) and the scripts are readable by anyone who gets the folder',
  );

  // ---- the folder ------------------------------------------------------------------------------
  /** Where the files go: `dir`, or its real path when the folder check resolves it. */
  let target = dir;
  let existing: string[] | null = null;
  let deleteFiles: string[] = [];
  let previousFiles: { path?: unknown }[] = [];
  /** The folder takes `a.png` and `A.png` for one file. */
  let caseless = false;
  const keyOf = (p: string) => (caseless ? pathKey(p) : p);
  if (dir !== null) {
    if (deps.checkDir) {
      const c = await deps.checkDir(dir);
      if (!c.ok) report.problems.folder = c.reason;
      else target = c.path;
    }
    if (report.problems.folder === null)
      report.problems.folder = checkExportFolder(target!, {
        projectDir: deps.projectDir,
        userDataDir: deps.userDataDir,
      });
    if (report.problems.folder === null) {
      const listedDir = await fs.listFiles(target!, false);
      existing = listedDir === null ? null : withoutExportTmp(listedDir);
      // a link would be written through (to a place outside the folder): never followed
      for (const p of existing ?? [])
        if (await fs.isLink(join(target!, ...p.split('/')))) {
          report.problems.folder = `the folder has ${p}, which is a link (the export never writes through links)`;
          break;
        }
    }
    if (report.problems.folder === null) {
      let previous: { files?: { path?: unknown }[] } | null = null;
      if (existing?.includes(EXPORT_MANIFEST_FILE))
        try {
          const raw = JSON.parse(await fs.readText(join(target!, EXPORT_MANIFEST_FILE))) as unknown;
          const ok =
            typeof raw === 'object' &&
            raw !== null &&
            (raw as { format?: unknown }).format === 'render-riff.export';
          if (ok) {
            const files = (raw as { files?: unknown }).files;
            previous = { files: Array.isArray(files) ? (files as { path?: unknown }[]) : [] };
          }
        } catch {
          previous = null;
        }
      previousFiles = previous?.files ?? [];
      caseless = await ignoresCase(fs, target!, existing ?? []);
      const plan = planExportWrite(withoutFallback(existing ?? []), previous, keyOf);
      if (!plan.ok) report.problems.folder = plan.reason;
      else {
        deleteFiles = plan.deleteFiles;
        // a file the previous export did not write is never replaced
        const takenKeys = new Set([...taken].map(keyOf));
        const kept = (existing ?? []).filter(
          (p) => p !== EXPORT_MANIFEST_FILE && !deleteFiles.includes(p) && takenKeys.has(keyOf(p)),
        );
        if (kept.length > 0)
          report.problems.folder = `the folder has ${kept[0]}, which the previous export did not write`;
      }
    }
  }

  // F6-10: a user-placed fallback.(mp4|webm|png|jpg) stays where it is; export.json names it
  const fallback = existing === null ? null : findFallback(existing);

  report.ok = !stopped(report);
  if (dir === null || target === null || !report.ok || deps.dryRun) return report;

  // the shader table must not have moved while the files were read (shaders.json and the GLSL
  // would come from different states of the project)
  if (deps.shadersNow) {
    const keys = (t: ExportShaders) => Object.keys(t.table).sort().join('\n');
    if (keys(await deps.shadersNow()) !== keys(info.shaders)) {
      report.problems.shaders.push({
        element: 'the output',
        message: 'the project changed during the export (the shader table moved); run it again',
      });
      report.ok = false;
      return report;
    }
  }

  // ---- write -----------------------------------------------------------------------------------
  const json: ExportJson = {
    ...manifest.json,
    files: outs.map(({ path, kind, hash, bytes }) => ({ path, kind, hash, bytes })),
    report: { notes: [...report.notes, ...report.fit.map((f) => f.message)] },
    resolution: info.settings.resolution,
    limits: { ...info.settings.limits },
    functionFiles: { ...functionFiles },
    scripts: scriptPaths,
    ...(fallback !== null ? { fallback } : {}),
  };
  const into = target;
  const tmp = existing === null ? exportTmpBeside(into) : join(into, EXPORT_TMP_NAME);
  const madeDirs = new Set<string>();
  const wrote: string[] = [];
  /** Refuses a link at `rel` or any of its folders under `root` (checked right before a move). */
  const noLink = async (root: string, rel: string): Promise<void> => {
    const parts = rel.split('/');
    for (let i = 1; i <= parts.length; i++) {
      const at = parts.slice(0, i).join('/');
      if (await fs.isLink(join(root, ...parts.slice(0, i))))
        throw new Error(
          `${at} in the export folder is a link; the export never writes through links`,
        );
    }
  };
  const mkdirIn = async (root: string, rel: string, track: boolean): Promise<void> => {
    const parts = posix.dirname(rel) === '.' ? [] : posix.dirname(rel).split('/');
    if (track) for (let i = 1; i <= parts.length; i++) madeDirs.add(parts.slice(0, i).join('/'));
    await fs.mkdir(join(root, ...parts));
  };
  /** Empties a temp folder file by file (a stopped run's, or this run's on a failure). */
  const emptyTmp = async (files: readonly string[], dirs: Iterable<string>): Promise<void> => {
    for (const p of files) await fs.unlink(join(tmp, ...p.split('/'))).catch(() => {});
    const sorted = [...dirs].sort((a, b) => b.split('/').length - a.split('/').length);
    for (const d of sorted) await fs.rmdir(join(tmp, ...d.split('/'))).catch(() => {});
    await fs.rmdir(tmp).catch(() => {});
  };
  const removeTmp = () => emptyTmp(wrote, madeDirs);
  const TRANSITIONAL = 'export.transitional.json';
  const all = [...outs.map((o) => o.path), EXPORT_MANIFEST_FILE];
  try {
    // a temp folder a stopped run left: emptied file by file (never a recursive delete)
    if (await fs.isLink(tmp)) throw new Error(`${basename(tmp)} is a link`);
    const stale = await fs.listFiles(tmp, false);
    if (stale !== null) {
      const dirs = new Set<string>();
      for (const p of stale)
        for (let d = posix.dirname(p); d !== '.'; d = posix.dirname(d)) dirs.add(d);
      await emptyTmp(stale, dirs);
      if ((await fs.listFiles(tmp, false)) !== null)
        throw new Error(
          `the temp folder ${basename(tmp)} of a stopped export could not be removed`,
        );
    }
    await fs.mkdir(tmp);
    for (const o of outs) {
      await mkdirIn(tmp, o.path, true);
      const to = join(tmp, ...o.path.split('/'));
      wrote.push(o.path);
      if ('from' in o) await copyVerified(fs, o.from, to, o, o.path);
      else if ('data' in o) await fs.writeBytes(to, o.data);
      else await fs.writeFile(to, o.text);
    }
    wrote.push(EXPORT_MANIFEST_FILE);
    await fs.writeFile(join(tmp, EXPORT_MANIFEST_FILE), serializeExportJson(json));
    if (existing === null) {
      await fs.mkdir(dirname(into));
      await fs.rename(tmp, into);
    } else {
      const move = async (from: string, rel: string): Promise<void> => {
        await noLink(into, rel);
        await mkdirIn(into, rel, false);
        await fs.rename(join(tmp, ...from.split('/')), join(into, ...rel.split('/')));
      };
      // 1. a transitional export.json listing the old and the new files: a run stopped from here
      //    on leaves a folder whose every file is listed (the next export accepts it). Paths are
      //    compared as they are spelled: until step 4 a file may have its old spelling
      const newPaths = new Set(all);
      const oldOnly = previousFiles.filter(
        (f): f is ExportJson['files'][number] =>
          typeof f.path === 'string' &&
          relativePathProblem(f.path) === null &&
          !newPaths.has(f.path),
      );
      wrote.push(TRANSITIONAL);
      await fs.writeFile(
        join(tmp, TRANSITIONAL),
        serializeExportJson({ ...json, files: [...json.files, ...oldOnly] }),
      );
      await move(TRANSITIONAL, EXPORT_MANIFEST_FILE);
      wrote.splice(wrote.indexOf(TRANSITIONAL), 1);
      // 2. the new files (the old index.html keeps its files until the new one is in)
      for (const p of all) {
        if (p === EXPORT_MANIFEST_FILE) continue;
        await move(p, p);
        wrote.splice(wrote.indexOf(p), 1);
      }
      // 3. the previous export's files that the new one does not have
      const newKeys = new Set(all.map(keyOf));
      for (const p of deleteFiles)
        if (!newKeys.has(keyOf(p))) {
          await noLink(into, p);
          await fs.unlink(join(into, ...p.split('/')));
        }
      // 4. a file moved onto its old spelling has kept that one
      if (caseless)
        for (const [have, want] of await respell(fs, into, all, (p) => noLink(into, p)))
          report.warnings.push(
            `${want} is named ${have} in the folder (it could not be renamed): a server that tells upper from lower case will not find it`,
          );
      // 5. the final export.json
      await move(EXPORT_MANIFEST_FILE, EXPORT_MANIFEST_FILE);
      wrote.splice(wrote.indexOf(EXPORT_MANIFEST_FILE), 1);
      await removeTmp();
    }
  } catch (e) {
    await removeTmp();
    throw new Error(`could not write the export folder: ${errText(e)}`, { cause: e });
  }
  report.written = { dir, files: all.length };
  return report;
}
