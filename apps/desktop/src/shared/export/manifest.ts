/**
 * F6-2 (plan f6-export): the export manifest as one pure function. `buildExportManifest` collects
 * every project file the web player reads (scene, timelines, effect files, function GLSL, SDF
 * maps, material files with their GLSL, LUT `.cube`, audio) from the scene and the timelines, and
 * their images (M4X), every post pass of the `post/` folder with its GLSL (no scene names them), reports what is missing, refuses
 * what must not leave the project (secrets, absolute paths, paths that escape the project), and
 * builds the `export.json` body. No fs: the caller (main, F6-8) reads the project and passes the
 * files that exist with their hash and size. The folder rules (`checkExportFolder`,
 * `planExportWrite`) are pure predicates over paths and listings.
 */
import {
  FREE_PARTICLES_EFFECT_ID,
  FREE_PARTICLES_LANE_ID,
  MAX_POST_FILES,
  POST_DIR,
  postFileName,
  type PostFile,
} from '@render-riff/features';
import {
  DEFAULT_MATERIAL_ID,
  materialFileName,
  MATERIALS_DIR,
  sceneMaterialIds,
  TEXTURES_DIR,
  type MaterialFile,
  type Scene,
} from '@render-riff/scene';
import type { TimelineAsset } from '@render-riff/timeline';

export const EXPORT_FORMAT_VERSION = 1;
export const EXPORT_MANIFEST_FILE = 'export.json';

/**
 * The first ten are project files `buildExportManifest` collects. The writer (F6-8,
 * main/export/write.ts) adds what it generates: `shaders` (`shaders.json`), `script` (a project
 * script as `.js`) and `player` (the player's build: `index.html`, `assets/`, `rr/api/`).
 */
export type ExportFileKind =
  | 'scene'
  | 'timeline'
  | 'effect'
  | 'glsl'
  | 'sdf-map'
  | 'material'
  | 'post'
  | 'lut'
  | 'texture'
  | 'audio'
  | 'shaders'
  | 'script'
  | 'player';

export type FileInfo = { hash: string; bytes: number };

export type ExportInput = {
  /** Target profile id (`webgpu-player`). */
  profile: string;
  scene: FileInfo & { name: string; doc: Scene };
  /** Parsed timelines by name (`timelines/<name>.timeline.json`) that exist in the project. */
  timelines: ReadonlyMap<string, FileInfo & { asset: TimelineAsset }>;
  /** The scene's material files by id (`materials/<id>.material.json`) that exist and parse. */
  materials?: ReadonlyMap<string, MaterialFile>;
  /** Every post pass file of the project by id (`post/<id>.post.json`); null = it does not parse. */
  postPasses?: ReadonlyMap<string, PostFile | null>;
  /** Every project file that exists (relative path -> hash and size). */
  projectFiles: ReadonlyMap<string, FileInfo>;
  /** Effect ids the app provides without a project file. */
  builtinEffects: ReadonlySet<string>;
  /** `project.json` `settings.functionFiles` and the default path of each function id. */
  functionFiles: Readonly<Record<string, string>>;
  functionDefaults: Readonly<Record<string, string>>;
  /** Text of files to scan for secrets (relative path -> text). Optional. */
  texts?: ReadonlyMap<string, string>;
};

export type ExportEntry = {
  path: string;
  kind: ExportFileKind;
  hash: string;
  bytes: number;
  /** Elements that read the file (`entity "Sparks"`, `timeline "intro"`, `function field.fieldUpdate`). */
  usedBy: string[];
};

/** A problem with an element named (`element` = where it was found). */
export type ExportProblem = { element: string; path: string; message: string };

export type ExportJson = {
  format: 'render-riff.export';
  version: typeof EXPORT_FORMAT_VERSION;
  profile: string;
  scene: string;
  /** Every file of the folder but `export.json` itself (a later export deletes exactly these). */
  files: { path: string; kind: ExportFileKind; hash: string; bytes: number }[];
  report: { notes: string[] };
  /** F6-8, read by the player (apps/player/src/export-folder.ts): `render.resolution` at export. */
  resolution?: string;
  /** GPU limits the scene needs (never machine info); `{}` = not checked. */
  limits?: Record<string, number>;
  /** The project's function file map (function id -> `<sketch>/<file>`). */
  functionFiles?: Record<string, string>;
  /** Project-relative `scripts/**\/*.ts` written as `.js`. */
  scripts?: string[];
  /** F6-10: the user's `fallback.(mp4|webm|png|jpg)` in the folder, shown when WebGPU is missing. */
  fallback?: string;
};

export type ExportManifest = {
  /** No missing file and nothing refused: the export can be written. */
  ok: boolean;
  entries: ExportEntry[];
  missing: ExportProblem[];
  refused: ExportProblem[];
  notes: string[];
  json: ExportJson;
};

// ---- path and content checks --------------------------------------------------------------------

const ABSOLUTE_RE = /^(\/|\\|[A-Za-z]:[\\/]|~[\\/]|file:)/;

/** Why `path` cannot be an exported project-relative path, or null. */
export function relativePathProblem(path: string): string | null {
  if (path === '') return 'empty path';
  if (path.includes('\0')) return 'path has a NUL character';
  if (ABSOLUTE_RE.test(path)) return 'absolute path';
  if (path.includes('\\')) return 'backslash in path (use /)';
  const parts = path.split('/');
  if (parts.includes('..')) return 'path escapes the project (..)';
  if (parts.some((p) => p === '' || p === '.')) return 'path has an empty or . segment';
  return null;
}

/** A string value that looks like an absolute path (a machine-specific location). */
export const looksAbsolute = (s: string): boolean => s.length > 1 && ABSOLUTE_RE.test(s);

const SECRET_PATTERNS: readonly { name: string; re: RegExp }[] = [
  { name: 'private key', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { name: 'AWS access key id', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'GitHub token', re: /\bgh[pousr]_[A-Za-z0-9]{30,}\b/ },
  { name: 'API key (sk-)', re: /\bsk-[A-Za-z0-9_-]{20,}/ },
  { name: 'Slack token', re: /\bxox[abprs]-[A-Za-z0-9-]{10,}/ },
  { name: 'bearer token', re: /\bBearer\s+[A-Za-z0-9._~+/=-]{20,}/ },
  {
    name: 'credential assignment',
    re: /\b(api[_-]?key|secret|password|passwd|token|access[_-]?key)\b["']?\s*[:=]\s*["']?[A-Za-z0-9._~+/=-]{12,}/i,
  },
];

/** Names of the secret patterns `text` matches (empty = none). */
export const secretsIn = (text: string): string[] =>
  SECRET_PATTERNS.filter((p) => p.re.test(text)).map((p) => p.name);

/** Every string in a JSON value with its path (`entities[2].components[0].data.map`). */
function* walkStrings(v: unknown, at: string): Generator<{ at: string; value: string }> {
  if (typeof v === 'string') yield { at, value: v };
  else if (Array.isArray(v))
    for (let i = 0; i < v.length; i++) yield* walkStrings(v[i], `${at}[${i}]`);
  else if (typeof v === 'object' && v !== null)
    for (const [k, x] of Object.entries(v)) yield* walkStrings(x, at === '' ? k : `${at}.${k}`);
}

// ---- the manifest -------------------------------------------------------------------------------

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export function buildExportManifest(input: ExportInput): ExportManifest {
  const entries = new Map<string, ExportEntry>();
  const missing: ExportProblem[] = [];
  const refused: ExportProblem[] = [];
  const notes: string[] = [];

  const refuse = (element: string, path: string, message: string) =>
    refused.push({ element, path, message });

  /** Adds `path` as read by `element`; checks it exists in the project. */
  const reference = (path: string, kind: ExportFileKind, element: string): void => {
    const bad = relativePathProblem(path);
    if (bad !== null) return void refuse(element, path, bad);
    const have = entries.get(path);
    if (have) {
      if (!have.usedBy.includes(element)) have.usedBy.push(element);
      return;
    }
    const info = input.projectFiles.get(path);
    if (!info)
      return void missing.push({ element, path, message: 'file not found in the project' });
    entries.set(path, { path, kind, hash: info.hash, bytes: info.bytes, usedBy: [element] });
  };

  const scanStrings = (root: unknown, base: string, element: string): void => {
    for (const { at, value } of walkStrings(root, '')) {
      const where = `${element} ${base}${at === '' ? '' : at.startsWith('[') ? at : `.${at}`}`;
      for (const s of secretsIn(value)) refuse(element, where, `contains a secret (${s})`);
      if (looksAbsolute(value)) refuse(element, where, `absolute path ${JSON.stringify(value)}`);
    }
  };

  // scene
  const { scene } = input;
  const scenePath = `scenes/${scene.name}.scene.json`;
  entries.set(scenePath, {
    path: scenePath,
    kind: 'scene',
    hash: scene.hash,
    bytes: scene.bytes,
    usedBy: ['export'],
  });
  scanStrings(scene.doc, '', `scene "${scene.name}"`);

  // M2e: mesh or SDF object -> `materials/<id>.material.json` -> its GLSL file and (M4X) its images
  const material = (id: string, element: string): void => {
    const path = `${MATERIALS_DIR}/${materialFileName(id)}`;
    // without a default the meshes have the built-in look, as in the app
    if (id === DEFAULT_MATERIAL_ID && !input.projectFiles.has(path)) return;
    const file = input.materials?.get(id);
    if (!file && input.projectFiles.has(path))
      return void missing.push({ element, path, message: 'the material file cannot be read' });
    reference(path, 'material', element);
    if (file?.shader !== undefined)
      reference(`${MATERIALS_DIR}/${file.shader}`, 'glsl', `material "${id}"`);
    for (const image of Object.values(file?.textures ?? {}))
      reference(`${TEXTURES_DIR}/${image}`, 'texture', `material "${id}"`);
  };

  const timelineNames: string[] = [];
  for (const e of scene.doc.entities) {
    const label = `entity "${e.name}"`;
    for (const id of sceneMaterialIds([e])) material(id, label);
    for (const c of e.components) {
      const d = isObj(c.data) ? c.data : {};
      if (c.type === 'timelineDirector' && typeof d['timeline'] === 'string')
        if (!timelineNames.includes(d['timeline'])) timelineNames.push(d['timeline']);
      if (c.type === 'particles') {
        const lane = d['lane'];
        if (lane === FREE_PARTICLES_LANE_ID) {
          // FU4: the project's file is optional; without it the shipped effect plays (the player
          // has it built in, so no file is written for it)
          const path = `vfx/${FREE_PARTICLES_EFFECT_ID}.vfx.json`;
          if (input.projectFiles.has(path)) reference(path, 'effect', label);
          else notes.push(`${label}: built-in effect ${FREE_PARTICLES_EFFECT_ID}`);
        } else if (typeof lane === 'string' && lane !== '') {
          if (input.builtinEffects.has(lane)) notes.push(`${label}: built-in effect ${lane}`);
          else reference(`vfx/${lane}.vfx.json`, 'effect', label);
        }
      }
      if (c.type === 'sdf' && typeof d['map'] === 'string' && d['map'] !== '')
        reference(`sdf/${d['map']}`, 'sdf-map', label);
      if (c.type === 'postProcess') {
        const grade = d['grade'];
        const lut = isObj(grade) && isObj(grade['lut']) ? grade['lut']['path'] : undefined;
        if (typeof lut === 'string' && lut !== '') reference(lut, 'lut', label);
      }
    }
  }
  // G5P7: every pass of `post/` -> its GLSL file. One that is off too: a script, a timeline or MIDI
  // may turn it on
  const postPasses = input.postPasses ?? new Map<string, PostFile | null>();
  for (const [id, file] of postPasses) {
    const path = `${POST_DIR}/${postFileName(id)}`;
    if (!file) {
      missing.push({ element: 'project', path, message: 'the post pass file cannot be read' });
      continue;
    }
    reference(path, 'post', 'project');
    reference(`${POST_DIR}/${file.shader}`, 'glsl', `post pass "${id}"`);
  }
  if (postPasses.size > MAX_POST_FILES)
    missing.push({
      element: 'project',
      path: `${POST_DIR}/`,
      message: `${postPasses.size} post pass files, but only ${MAX_POST_FILES} run: delete the ones that are not used`,
    });

  // timelines
  for (const name of timelineNames) {
    const element = `timeline "${name}"`;
    const tl = input.timelines.get(name);
    const path = `timelines/${name}.timeline.json`;
    if (!tl) {
      missing.push({
        element: `scene "${scene.name}"`,
        path,
        message: `the timeline director references ${element}, which is not in the project`,
      });
      continue;
    }
    entries.set(path, {
      path,
      kind: 'timeline',
      hash: tl.hash,
      bytes: tl.bytes,
      usedBy: [`scene "${scene.name}"`],
    });
    scanStrings(tl.asset, '', element);
    if (tl.asset.audio) reference(tl.asset.audio.file, 'audio', element);
  }

  // function files (the path a function uses: the project's entry, else its default)
  for (const id of Object.keys(input.functionDefaults).sort()) {
    const path = input.functionFiles[id] ?? input.functionDefaults[id]!;
    const element = `function ${id}`;
    const bad = relativePathProblem(path);
    if (bad !== null) {
      refuse(element, path, bad);
      continue;
    }
    if (input.projectFiles.has(path)) reference(path, 'glsl', element);
    else notes.push(`${element}: ${path} is not in the project, the default body is written`);
  }

  // secrets in file texts
  for (const [path, text] of input.texts ?? []) {
    if (!entries.has(path)) continue;
    for (const s of secretsIn(text)) refuse(`file ${path}`, path, `contains a secret (${s})`);
  }

  const refusedPaths = new Set(refused.map((r) => r.path));
  const list = [...entries.values()]
    .filter((e) => !refusedPaths.has(e.path))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const json: ExportJson = {
    format: 'render-riff.export',
    version: EXPORT_FORMAT_VERSION,
    profile: input.profile,
    scene: scene.name,
    files: list.map(({ path, kind, hash, bytes }) => ({ path, kind, hash, bytes })),
    report: { notes: [...notes].sort() },
  };
  return {
    ok: missing.length === 0 && refused.length === 0,
    entries: list,
    missing,
    refused,
    notes,
    json,
  };
}

/** The `export.json` text (stable key order, trailing newline). */
export const serializeExportJson = (json: ExportJson): string =>
  `${JSON.stringify(json, null, 2)}\n`;

// ---- the export folder --------------------------------------------------------------------------

/** `/a/b/` and `/A/B` -> `/a/b`; backslashes become `/`. Case is dropped (case-insensitive file systems). */
const normalizeDir = (p: string): string =>
  p.replace(/\\/g, '/').replace(/\/+/g, '/').replace(/\/$/, '').toLowerCase();

/** `child` is `parent` or inside it. */
export function isSameOrInside(child: string, parent: string): boolean {
  const c = normalizeDir(child);
  const p = normalizeDir(parent);
  return p !== '' && (c === p || c.startsWith(`${p}/`));
}

/** Why `dir` cannot be the export folder, or null. Absolute paths only. */
export function checkExportFolder(
  dir: string,
  ctx: { projectDir: string; userDataDir: string },
): string | null {
  if (!/^(\/|[A-Za-z]:[\\/])/.test(dir)) return 'the export folder must be an absolute path';
  if (dir.split(/[\\/]/).includes('..')) return 'the export folder path has ..';
  const n = normalizeDir(dir);
  if (n === '' || /^[a-z]:$/.test(n)) return 'the export folder cannot be a file system root';
  if (isSameOrInside(dir, ctx.projectDir))
    return 'the export folder is inside the project (autosave and the watcher would see it)';
  if (isSameOrInside(dir, ctx.userDataDir))
    return 'the export folder is inside the app data folder';
  return null;
}

export type WritePlan = { ok: true; deleteFiles: string[] } | { ok: false; reason: string };

/**
 * What a write into a folder may do. `entries` = the folder's top-level and nested file paths
 * (relative, `/`), `previous` = the parsed previous `export.json` (null when there is none or it
 * cannot be read). An empty folder: nothing to delete. A folder with a previous manifest: only
 * the files that manifest lists (and `export.json`) are deleted, never a folder and never a path
 * outside it. Anything else is refused. `key`: equal for paths that are one file in that folder
 * (a file system that ignores case).
 */
export function planExportWrite(
  entries: readonly string[],
  previous: { files?: readonly { path?: unknown }[] } | null,
  key: (path: string) => string = (path) => path,
): WritePlan {
  if (entries.length === 0) return { ok: true, deleteFiles: [] };
  if (!entries.includes(EXPORT_MANIFEST_FILE) || previous === null)
    return {
      ok: false,
      reason: `the folder is not empty and has no readable ${EXPORT_MANIFEST_FILE} from a previous export`,
    };
  const listed = new Set<string>();
  for (const f of previous.files ?? []) {
    if (typeof f.path !== 'string' || relativePathProblem(f.path) !== null) continue;
    listed.add(key(f.path));
  }
  const deleteFiles = entries.filter((e) => listed.has(key(e))).sort();
  return { ok: true, deleteFiles };
}
