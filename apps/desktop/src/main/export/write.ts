/**
 * F6-8 (plan f6-export): the web player export. `exportWebPlayer` reads the project through an
 * injected file system, builds the report (`export.check`: `dir` null, nothing is written) and,
 * given a folder and no problem, writes the folder (`export.run`, File > Export Web Player...).
 *
 * What is written: the project files of the manifest (F6-2: scene, timelines, effect files,
 * function GLSL, SDF maps, LUT, audio) as they are; the shipped effect files and default function
 * bodies the project lacks (the player reads without a fallback); `shaders.json` (the output's
 * table, F6-3); the scripts as JS (F6-5); the player's build (F6-7: `index.html`, `assets/`,
 * `rr/api/`); and `export.json` last (it lists every other file).
 *
 * Folder rules (plan "書き出し先のフォルダの安全"): never inside the project or the app data
 * folder; only a missing / empty folder or one holding a previous `export.json`; of a previous
 * export only the files its `export.json` lists are deleted, one by one (no recursive delete).
 * Everything is first written to a temp folder beside the target; a new target is that folder
 * renamed, an existing one gets the files moved in one by one, `export.json` last. A problem
 * stops the export before anything is touched.
 */
import { createHash } from 'node:crypto';
import { basename, dirname, join, posix } from 'node:path';
import { WEBGPU_PLAYER_PROFILE, sceneFit, type FitProblem } from '@render-riff/features';
import { parseSceneFile, type Scene, type SceneRegistry } from '@render-riff/scene';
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
import { EXPORT_SHADERS_FILE } from '../../shared/export/shader-table';
import type { FunctionFiles } from '../../shared/function-files';
import { SCRIPTS_DIR, type ScriptModulesInfo } from '../../shared/scripts';
import { findFallback, withoutFallback } from './fallback';
import { exportedScriptPath, exportScripts } from './scripts';

/** The file system the export uses (main: node-fs.ts; tests: in memory). Absolute paths. */
export type ExportFs = {
  /**
   * Every file under `dir`, relative with `/`; null when `dir` does not exist. `project`: the
   * listing of a project folder (hidden names, `node_modules` and links are left out).
   */
  listFiles(dir: string, project: boolean): Promise<string[] | null>;
  readText(path: string): Promise<string>;
  /** sha256 (hex) and size of a file. */
  info(path: string): Promise<FileInfo>;
  writeFile(path: string, text: string): Promise<void>;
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
  /** A name part unique per run (the temp folder). */
  tag?: () => string;
};

type Out = { path: string; kind: ExportFileKind; hash: string; bytes: number } & (
  { from: string } | { text: string }
);

const TIMELINE_RE = /^timelines\/(.+)\.timeline\.json$/;
const TEXT_KINDS: readonly ExportFileKind[] = ['scene', 'timeline', 'effect', 'glsl', 'sdf-map'];
const MB = 1024 * 1024;
/** Plan "容量と読み込み時間の目標". */
export const EXPORT_DATA_WARN_BYTES = 1 * MB;
export const EXPORT_AUDIO_FILE_WARN_BYTES = 100 * MB;
export const EXPORT_FOLDER_WARN_BYTES = 50 * MB;

const textInfo = (text: string): FileInfo => ({
  hash: createHash('sha256').update(text, 'utf8').digest('hex'),
  bytes: Buffer.byteLength(text, 'utf8'),
});

const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * What an effect file's stacks name (every `module` string): built-in module types, and custom
 * module files (`<name>.glsl`, a file beside the effect in `vfx/`). Undefined: not JSON.
 */
export function effectModuleRefs(text: string): { types: string[]; files: string[] } | undefined {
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
      if (typeof m === 'string') (m.endsWith('.glsl') ? files : types).add(m);
      Object.values(o).forEach(walk);
    }
  };
  walk(raw);
  return { types: [...types], files: [...files] };
}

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
    size: { files: 0, bytes: 0, playerBytes: 0, audioBytes: 0, dataBytes: 0 },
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

  // ---- scene and timelines ----------------------------------------------------------------
  const scenePath = `scenes/${info.scene}.scene.json`;
  let scene: Scene | null = null;
  if (!project.has(scenePath)) report.problems.scene.push(`${scenePath}: not found in the project`);
  else {
    const r = parseSceneFile(await fs.readText(src(scenePath)), {}, scenePath);
    if (!r.ok) report.problems.scene.push(r.problem);
    else if (r.migratedFrom !== undefined)
      report.problems.scene.push(
        `${scenePath}: the file is an older scene version (${r.migratedFrom}); open and save it first`,
      );
    else scene = r.scene;
  }
  if (!scene) return report;

  const timelines = new Map<string, FileInfo & { asset: TimelineAsset }>();
  const badTimelines = new Map<string, string>();
  for (const path of listed) {
    const name = TIMELINE_RE.exec(path)?.[1];
    if (name === undefined || name.includes('/')) continue;
    const t = parseTimelineFile(await fs.readText(src(path)), path);
    if (t.ok) timelines.set(name, { ...(await fs.info(src(path))), asset: t.timeline });
    else badTimelines.set(path, t.errors.map((e) => e.message).join('; '));
  }

  // ---- the manifest (two passes: which files, then their hash / size / text) ------------------
  const functionFiles = await deps.functionFiles();
  const functionDefaults = Object.fromEntries(info.settings.functions.map((f) => [f.id, f.path]));
  const builtinEffects = new Set(
    info.settings.effects.filter((e) => !project.has(e.path)).map((e) => e.id),
  );
  const sceneInfo = await fs.info(src(scenePath));
  const input = (projectFiles: ReadonlyMap<string, FileInfo>, texts: ReadonlyMap<string, string>) =>
    buildExportManifest({
      profile: WEBGPU_PLAYER_PROFILE.id,
      scene: { ...sceneInfo, name: info.scene, doc: scene },
      timelines,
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
    infos.set(e.path, await fs.info(src(e.path)));
    if (TEXT_KINDS.includes(e.kind)) texts.set(e.path, await fs.readText(src(e.path)));
  }
  const manifest = input(infos, texts);
  report.problems.missing = manifest.missing.map((m) =>
    badTimelines.has(m.path) ? { ...m, message: badTimelines.get(m.path)! } : m,
  );
  report.problems.refused = [...manifest.refused];
  report.notes = [...manifest.notes].sort();

  const outs: Out[] = manifest.entries.map((e) => ({
    path: e.path,
    kind: e.kind,
    hash: e.hash,
    bytes: e.bytes,
    from: src(e.path),
  }));
  const taken = new Set(outs.map((o) => o.path));
  const refuse = (p: ExportProblem) => report.problems.refused.push(p);
  /** A generated text: scanned for secrets and for this machine's folders before it is kept. */
  const addText = (path: string, kind: ExportFileKind, text: string, element: string): void => {
    if (taken.has(path)) return;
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
      const text = texts.get(e.path) ?? (await fs.readText(src(e.path)));
      effectTexts.set(e.id, text);
      if (!effectCopies.includes(e)) continue;
      for (const s of secretsIn(text))
        refuse({ element: `effect ${e.id}`, path: e.path, message: `contains a secret (${s})` });
      taken.add(e.path);
      outs.push({
        path: e.path,
        kind: 'effect',
        ...(await fs.info(src(e.path))),
        from: src(e.path),
      });
    }
  }
  for (const f of info.settings.functions) {
    const path = functionFiles[f.id] ?? f.path;
    if (project.has(path) || f.defaultText === '' || relativePathProblem(path) !== null) continue;
    addText(path, 'glsl', f.defaultText, `function ${f.id}`);
  }

  // the custom module files the exported effect files name (`vfx/<name>.glsl`, read by the player)
  const effectFiles = new Map<string, string>(effectTexts);
  for (const o of outs)
    if (o.kind === 'effect' && 'from' in o && texts.has(o.path))
      effectFiles.set(o.path, texts.get(o.path)!);
  for (const [effect, text] of effectFiles)
    for (const file of effectModuleRefs(text)?.files ?? []) {
      const path = `vfx/${file}`;
      if (taken.has(path) || relativePathProblem(path) !== null) continue;
      if (!project.has(path)) {
        report.warnings.push(
          `effect ${effect}: its module file ${path} is not in the project; that module does not run`,
        );
        continue;
      }
      const body = await fs.readText(src(path));
      for (const sec of secretsIn(body))
        refuse({ element: `effect ${effect}`, path, message: `contains a secret (${sec})` });
      taken.add(path);
      outs.push({ path, kind: 'glsl', ...(await fs.info(src(path))), from: src(path) });
    }

  // ---- shaders ---------------------------------------------------------------------------------
  report.problems.shaders = info.shaders.problems.map((p) =>
    p.type === 'compile-failed'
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
  const scriptSources: { path: string; source: string }[] = [];
  for (const path of scriptPaths)
    scriptSources.push({ path, source: await fs.readText(src(path)) });
  const modules = deps.modules();
  if (scriptSources.length > 0 && modules === null)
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
      const from = join(deps.playerDir, ...p.split('/'));
      taken.add(p);
      outs.push({ path: p, kind: 'player', ...(await fs.info(from)), from });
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
  const player = outs.filter((o) => o.kind === 'player');
  report.size = {
    files: outs.length + 1,
    bytes: sum(outs),
    playerBytes: sum(player),
    audioBytes: sum(audio),
    dataBytes: sum(outs) - sum(player) - sum(audio),
  };
  const mb = (n: number) => `${(n / MB).toFixed(1)} MB`;
  for (const a of audio) {
    if (/\.(ogg|flac)$/i.test(a.path))
      report.warnings.push(`${a.path}: not every browser decodes this format (wav / mp3 / m4a do)`);
    if (a.bytes > EXPORT_AUDIO_FILE_WARN_BYTES)
      report.warnings.push(`${a.path}: ${mb(a.bytes)}, above the 100 MB a static host may refuse`);
  }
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
  let existing: string[] | null = null;
  let deleteFiles: string[] = [];
  if (dir !== null) {
    report.problems.folder = checkExportFolder(dir, {
      projectDir: deps.projectDir,
      userDataDir: deps.userDataDir,
    });
    if (report.problems.folder === null) {
      existing = await fs.listFiles(dir, false);
      let previous: { files?: { path?: unknown }[] } | null = null;
      if (existing?.includes(EXPORT_MANIFEST_FILE))
        try {
          const raw = JSON.parse(await fs.readText(join(dir, EXPORT_MANIFEST_FILE))) as unknown;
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
      const plan = planExportWrite(withoutFallback(existing ?? []), previous);
      if (!plan.ok) report.problems.folder = plan.reason;
      else {
        deleteFiles = plan.deleteFiles;
        // a file the previous export did not write is never replaced
        const kept = (existing ?? []).filter(
          (p) => p !== EXPORT_MANIFEST_FILE && !deleteFiles.includes(p) && taken.has(p),
        );
        if (kept.length > 0)
          report.problems.folder = `the folder has ${kept[0]}, which the previous export did not write`;
      }
    }
  }

  // F6-10: a user-placed fallback.(mp4|webm|png|jpg) stays where it is; export.json names it
  const fallback = existing === null ? null : findFallback(existing);

  report.ok = !stopped(report);
  if (dir === null || !report.ok) return report;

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
  const tag = deps.tag?.() ?? `${process.pid}-${Date.now().toString(36)}`;
  const tmp = join(dirname(dir), `.${basename(dir)}.rr-export-${tag}.tmp`);
  if ((await fs.listFiles(tmp, false)) !== null)
    throw new Error(`the temp folder ${basename(tmp)} already exists beside the export folder`);
  const madeDirs = new Set<string>();
  const wrote: string[] = [];
  const mkdirIn = async (root: string, rel: string): Promise<void> => {
    const parts = posix.dirname(rel) === '.' ? [] : posix.dirname(rel).split('/');
    for (let i = 1; i <= parts.length; i++) madeDirs.add(parts.slice(0, i).join('/'));
    await fs.mkdir(join(root, ...parts));
  };
  const all = [...outs.map((o) => o.path), EXPORT_MANIFEST_FILE];
  /** Removes what this run put under `tmp`: files one by one, then the (empty) folders. */
  const removeTmp = async (): Promise<void> => {
    for (const p of wrote) await fs.unlink(join(tmp, ...p.split('/'))).catch(() => {});
    const dirs = [...madeDirs].sort((a, b) => b.split('/').length - a.split('/').length);
    for (const d of dirs) await fs.rmdir(join(tmp, ...d.split('/'))).catch(() => {});
    await fs.rmdir(tmp).catch(() => {});
  };
  try {
    await fs.mkdir(tmp);
    for (const o of outs) {
      await mkdirIn(tmp, o.path);
      const to = join(tmp, ...o.path.split('/'));
      wrote.push(o.path);
      if ('from' in o) await fs.copyFile(o.from, to);
      else await fs.writeFile(to, o.text);
    }
    wrote.push(EXPORT_MANIFEST_FILE);
    await fs.writeFile(join(tmp, EXPORT_MANIFEST_FILE), serializeExportJson(json));
    if (existing === null) {
      await fs.mkdir(dirname(dir));
      await fs.rename(tmp, dir);
    } else {
      // the previous export's files that the new one does not have go first (its export.json
      // still lists them, so a stop here leaves a folder the next export accepts)
      for (const p of deleteFiles)
        if (!taken.has(p) && p !== EXPORT_MANIFEST_FILE)
          await fs.unlink(join(dir, ...p.split('/')));
      for (const p of all) {
        await mkdirIn(dir, p);
        await fs.rename(join(tmp, ...p.split('/')), join(dir, ...p.split('/')));
        wrote.splice(wrote.indexOf(p), 1);
      }
      await removeTmp();
    }
  } catch (e) {
    await removeTmp();
    throw new Error(`could not write the export folder: ${errText(e)}`, { cause: e });
  }
  report.written = { dir, files: all.length };
  return report;
}
