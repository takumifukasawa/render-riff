/**
 * Last-good persistence (decision 0011 #15, T410): after every successful apply the output side
 * saves the sources that are live (GLSL text per editable-function id) and the settings among the
 * params (P402: live param values are NOT saved; a start begins from the scene's authored values). One small JSON file per
 * project folder in userData (`last-good/<key>.json`, RV01; written atomically by
 * main/last-good-file.ts):
 *
 *   { "version": 1, "sources": { "<function id>": "<glsl text>" }, "params": { "<param id>": <value> } }
 *
 * plus `"scene": {"name", "scene"}` = the authored scene the output last rendered (SC01, decision
 * 0014 "included in last-good": the output shows it at start before the editor links, and a bad
 * scene file starts from it), and `"restoring": true` while a restore at start has not yet reached a stable picture (the
 * crash-loop breaker, R401: a start that finds it set starts without the saved sources), and
 * `"stage3Open": <bool>` = whether the stage-3 view was open (R413; reopened at start).
 *
 * Pure (no fs, no GPU): the renderer builds it, main validates it with `parseLastGood` before it
 * touches the disk, and both read it back through the same function (a bad / foreign file is
 * dropped entry by entry, never trusted).
 */
import {
  MAX_SCENE_FILE_BYTES,
  isSceneName,
  serializeSceneFile,
  readScene,
  type Scene,
} from '@render-riff/scene';
import { MAX_CODE_BYTES, utf8Length } from './ipc-validation';

export const LAST_GOOD_VERSION = 1;
const MAX_ENTRIES = 256;
const MAX_ID_LEN = 128;
/**
 * R411: the largest last-good file read: the scene (scene-file cap) + every source at its cap,
 * doubled for JSON escaping, + 1 MB for params and keys. A bigger file is not a last-good file.
 */
export const MAX_LAST_GOOD_FILE_BYTES =
  MAX_SCENE_FILE_BYTES + 2 * MAX_ENTRIES * MAX_CODE_BYTES + 1024 * 1024;

/** A param value as the registry stores it: number, bool, enum string, or a vector / colour. */
export type LastGoodParam = number | boolean | string | number[];

export interface LastGood {
  version: typeof LAST_GOOD_VERSION;
  sources: Record<string, string>;
  params: Record<string, LastGoodParam>;
  /**
   * Set while the saved sources are being restored at start, cleared after a run of good frames.
   * Still set at the next start = that restore crashed or hung: start without the sources.
   */
  restoring?: true;
  /** SC01: the authored scene the output window last received (absent = none yet). */
  scene?: LastGoodScene;
  /**
   * R413 (review 4b F1): the stage-3 view was open (it draws the scene's meshes, lights, shadows
   * and SDF objects): a restart reopens it. Absent (older files) = closed, as before.
   */
  stage3Open?: boolean;
}

export interface LastGoodScene {
  /** Scene name (`scenes/<name>.scene.json`). */
  name: string;
  scene: Scene;
}

/** The render resolution preset, saved in `params` under this id (a setting). */
export const LAST_GOOD_RESOLUTION_ID = 'render.resolution';
/**
 * T419c: dynamic resolution on / off (boolean, default off), saved next to the render resolution:
 * both say how the output is configured, so it is a setting, not a live value.
 */
export const LAST_GOOD_DYNAMIC_RESOLUTION_ID = 'render.dynamicResolution';
/** The grade LUT file as a live param id (the scene's Post Process Volume authors it; not saved). */
export const LAST_GOOD_LUT_ID = 'grade.lut.path';

/**
 * P402 (decision 0015 addendum Q76, "Start from the beginning"): which `params` entries survive a
 * start / an output-window reload. A param is either a **setting** (kept: it is how the output
 * is configured, not a value somebody is playing) or a **live value** (reset to the scene's
 * authored value, or the param default when no scene field references it). Only the render
 * resolution and dynamic resolution (T419c) are settings; every other param (post `bloom.*` / `tonemap.*` / `grade.*`,
 * `fullpass.*`, `camera.*` incl. the Orbit yaw / pitch / distance, Lighting / Shadow / SDF values,
 * the grade LUT path) is live. Settings that are not params (layout, MIDI bindings, output
 * placement, scene view settings) live in their own stores; the stage-3 open state is
 * `stage3Open`. Parsing still reads every entry (an older file's post params migrate into the
 * scene's Post Process Volume, A401 / P401); only these are written and restored.
 */
export const LAST_GOOD_SETTING_PARAM_IDS: ReadonlySet<string> = new Set([
  LAST_GOOD_RESOLUTION_ID,
  LAST_GOOD_DYNAMIC_RESOLUTION_ID,
]);

/** The setting entries of `params` (what a save writes and a start restores). */
export function settingParams(
  params: Readonly<Record<string, LastGoodParam>>,
): Record<string, LastGoodParam> {
  const out: Record<string, LastGoodParam> = {};
  for (const id of LAST_GOOD_SETTING_PARAM_IDS) {
    const v = params[id];
    if (v !== undefined) out[id] = v;
  }
  return out;
}

export function emptyLastGood(): LastGood {
  return { version: LAST_GOOD_VERSION, sources: {}, params: {} };
}

function isParam(v: unknown): v is LastGoodParam {
  if (typeof v === 'number') return Number.isFinite(v);
  if (typeof v === 'boolean' || typeof v === 'string')
    return typeof v !== 'string' || v.length < 256;
  return (
    Array.isArray(v) &&
    v.length <= 16 &&
    v.every((x) => typeof x === 'number' && Number.isFinite(x))
  );
}

/** The parsed file, or null when `raw` is not a last-good document of this version. */
export function parseLastGood(raw: unknown): LastGood | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (r['version'] !== LAST_GOOD_VERSION) return null;
  const out = emptyLastGood();
  if (r['restoring'] === true) out.restoring = true;
  if (typeof r['stage3Open'] === 'boolean') out.stage3Open = r['stage3Open'];
  const src = r['sources'];
  if (typeof src === 'object' && src !== null) {
    for (const [id, text] of Object.entries(src).slice(0, MAX_ENTRIES)) {
      if (id.length <= MAX_ID_LEN && typeof text === 'string' && utf8Length(text) <= MAX_CODE_BYTES)
        out.sources[id] = text;
    }
  }
  const params = r['params'];
  if (typeof params === 'object' && params !== null) {
    for (const [id, v] of Object.entries(params).slice(0, MAX_ENTRIES)) {
      if (id.length <= MAX_ID_LEN && isParam(v)) out.params[id] = v;
    }
  }
  const scene = r['scene'];
  if (typeof scene === 'object' && scene !== null) {
    const sc = scene as Record<string, unknown>;
    // A401: a last-good written before scene version 2 migrates (readScene); P401: an older scene
    // gets a Post Process Volume holding this file's post params (the look it rendered with)
    const v = readScene(sc['scene'], undefined, { postValues: out.params });
    // R411: a scene too large for its scene file is not kept either (it could never be saved)
    if (
      isSceneName(sc['name']) &&
      v.ok &&
      utf8Length(serializeSceneFile(v.scene)) <= MAX_SCENE_FILE_BYTES
    )
      out.scene = { name: sc['name'], scene: v.scene };
  }
  return out;
}

/**
 * The document to write for an IPC save (R411): the cleaned parse of `raw` (dropped entries, extra
 * keys and an invalid / oversized scene left out), never the raw payload. Throws unless `raw` is a
 * last-good document.
 */
export function cleanLastGood(raw: unknown): LastGood {
  const d = parseLastGood(raw);
  if (d === null) throw new Error('invalid last-good document');
  return d;
}
