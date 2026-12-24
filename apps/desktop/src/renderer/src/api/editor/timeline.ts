/**
 * TB5 (0029 §4): `timeline.apply` / `timeline.create` also live here (the editor owns documents).
 * TB3 (decision 0029 §3): `timeline.list` / `timeline.get` answer from the editor's timeline
 * documents (the editor target, as `scene.get {layer: 'authored'}`), so a read after an edit in
 * the editor (panel, `timeline.apply`) sees it without a race with the output's copy.
 *
 * - A file with a valid version is the editor's document (`status: 'ok'`, also while the file on
 *   disk became bad: the app keeps the last valid one); `unsaved` says it differs from the file.
 * - A file never valid in this session shows its problems (bad / unreadable).
 * - `snapshot` is the editor's rev (0029 §3, `TimelineDocs.rev`): it grows with every change of
 *   the documents, the files or their saved state, editor edits included (0: not known yet).
 */
import {
  TIMELINE_APPLY_MAX_BYTES,
  TIMELINE_APPLY_MAX_LABEL,
  TIMELINE_APPLY_MAX_OPS,
  type TimelineApplyResult,
  type TimelineCreateResult,
  type TimelineGetResult,
  type TimelineListEntry,
  type TimelineListResult,
} from '../../../../shared/api/methods-timeline';
import { createApiError } from '../../../../shared/api/protocol';
import type { TimelineCreateOptions, TimelineWriteResult } from '../../../../shared/timeline-files';
import {
  MAX_TIMELINE_FILE_BYTES,
  applyDocOps,
  estimateDocOpsBytes,
  estimateJsonBytes,
  isTimelineName,
  serializeTimelineFile,
  type DocOp,
  type TimelineAsset,
} from '@render-riff/timeline';
import { getTimelineDocs } from '../../timeline/docs-boot';
import { getEditorScene } from '../../scene/scene-boot';
import { flushTimelineSync, timelineSyncSeq } from '../../scene/timeline-sync';
import {
  applyTimelineSnapshot,
  editTimelineDoc,
  timelineDocStatus,
  type TimelineDocFile,
  type TimelineDocs,
} from '../../timeline/docs';
import { outputRefusal, outputTracksChanged } from '../output-params';
import { registerApiHandler, type ApiHandlerRegistry } from 'app-mcp-bridge/window';

export type EditorTimelineSources = () => TimelineDocs | null;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const byName = (docs: TimelineDocs | null): TimelineDocFile[] =>
  docs ? [...docs.files.values()].sort((a, b) => a.name.localeCompare(b.name)) : [];

/** A file listed by the API: a valid version, or the disk's problem (null: nothing to show). */
function entryOf(
  docs: TimelineDocs,
  f: TimelineDocFile,
): TimelineGetResult & { unsaved?: boolean } {
  if (f.history)
    return {
      name: f.name,
      status: 'ok',
      timeline: f.history.doc,
      unsaved: timelineDocStatus(docs, f.name) !== 'saved',
    };
  if (f.disk?.status === 'bad')
    return { name: f.name, status: 'bad', problems: [...f.disk.problems] };
  return { name: f.name, status: 'unreadable', problem: f.disk?.problems[0] ?? 'unknown' };
}

export function timelineList(docs: TimelineDocs | null): TimelineListResult {
  return {
    snapshot: docs?.rev ?? 0,
    timelines: byName(docs).map((f): TimelineListEntry => {
      const e = entryOf(docs!, f);
      if (e.status !== 'ok') return e;
      const a = e.timeline as TimelineAsset;
      return {
        name: e.name,
        status: 'ok',
        tickResolution: a.tickResolution,
        duration: a.duration,
        tracks: a.tracks.length,
        unsaved: e.unsaved === true,
      };
    }),
  };
}

export function timelineGet(docs: TimelineDocs | null, params: unknown): TimelineGetResult {
  if (!isRecord(params) || typeof params['name'] !== 'string' || params['name'] === '')
    throw createApiError('invalid', 'expected {name}', { path: ['name'] });
  const name = params['name'];
  const f = docs?.files.get(name);
  if (!docs || !f) {
    const names = byName(docs).map((x) => x.name);
    throw createApiError(
      'invalid',
      `no timeline "${name}" (timelines/${name}.timeline.json); timeline.list shows ${names.length === 0 ? 'none' : names.join(', ')}`,
      { path: ['name'], names },
    );
  }
  return entryOf(docs, f);
}

// ---- TB5: timeline.apply / timeline.create ------------------------------------------------------

export const DEFAULT_TIMELINE_EDIT_LABEL = 'API timeline edit';

/** What `timeline.apply` / `create` need beyond the documents. */
export type EditorTimelineEditing = {
  /**
   * The edit can be answered with a seq (the scene and its timeline sync are loaded). Checked
   * before anything applies: an edit answered `noEditor` after it applied would be doubled by a
   * client's retry. Absent: always ready.
   */
  ready?(): boolean;
  /** The seq of the newest batch sent to the output (scene or timeline: one series). */
  seq(): number;
  /** Create the file through main (editor role). Rejects with main's reason. */
  create(name: string, opts: TimelineCreateOptions): Promise<TimelineWriteResult>;
};

/** The editor window's: the scene sync's seq (flushed first) and the preload's create. */
export const editorTimelineEditing: EditorTimelineEditing = {
  ready: () => !!getEditorScene()?.timelineSync,
  seq: () => {
    const t = getEditorScene()?.timelineSync;
    if (!t) throw createApiError('noEditor', 'the scene is not loaded yet');
    flushTimelineSync(t); // a file that appeared is on the output before this seq
    return timelineSyncSeq(t);
  },
  create: (name, opts) => {
    const api = window.api?.timelineFiles;
    if (!api) return Promise.reject(new Error('the timeline files are not available'));
    return api.create(name, opts);
  },
};

const NOT_READY = 'the timeline files are not loaded yet';
const SCENE_NOT_READY = 'the scene is not loaded yet; nothing was applied';

/** Refuse before anything applies when the result's seq can't be given (see `ready`). */
function assertReady(ed: EditorTimelineEditing): void {
  if (ed.ready && !ed.ready()) throw createApiError('noEditor', SCENE_NOT_READY);
}

/** `data.path` of every refusal is relative to the call's params. */
const bad = (message: string, path: (string | number)[], data: Record<string, unknown> = {}) =>
  createApiError('invalid', message, { path, ...data });

function utf8Bytes(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      n += 4; // a surrogate pair
      i++;
    } else n += 3;
  }
  return n;
}

/**
 * The bytes of `doc` as a timeline file, or null when it is surely below the 16 MB file limit
 * (the cheap estimate, cached per subtree, is far under it: a file is at most a few times the
 * estimate's size, so only a large document is serialized).
 */
export function timelineFileBytesNearLimit(doc: unknown): number | null {
  if (estimateJsonBytes(doc) < MAX_TIMELINE_FILE_BYTES / 8) return null;
  return utf8Bytes(serializeTimelineFile(doc as TimelineAsset));
}

/** The ops of a `timeline.apply` call; throws `invalid` + `data.path`. */
export function parseTimelineApplyOps(raw: unknown): DocOp[] {
  if (!Array.isArray(raw) || raw.length === 0) throw bad('ops must be a non-empty array', ['ops']);
  if (raw.length > TIMELINE_APPLY_MAX_OPS)
    throw bad(`at most ${TIMELINE_APPLY_MAX_OPS} ops per call (got ${raw.length})`, ['ops']);
  const ops: DocOp[] = [];
  raw.forEach((o: unknown, i) => {
    if (!isRecord(o)) throw bad('an op must be an object {op, path, ...}', ['ops', i]);
    const kind = o['op'];
    if (kind !== 'set' && kind !== 'insert' && kind !== 'remove')
      throw bad('op must be "set", "insert" or "remove"', ['ops', i, 'op']);
    const path = o['path'];
    if (
      !Array.isArray(path) ||
      !path.every((k) => typeof k === 'string' || (Number.isInteger(k) && (k as number) >= 0))
    )
      throw bad('path must be a list of ids (strings) and indices (integers >= 0)', [
        'ops',
        i,
        'path',
      ]);
    if (path.length === 0)
      throw bad('replacing the whole timeline (path []) is not allowed here', ['ops', i, 'path']);
    const allowed =
      kind === 'insert'
        ? ['op', 'path', 'index', 'value']
        : kind === 'set'
          ? ['op', 'path', 'value']
          : ['op', 'path'];
    for (const k of Object.keys(o))
      if (!allowed.includes(k)) throw bad(`${kind} does not take "${k}"`, ['ops', i, k]);
    if (kind !== 'remove' && !('value' in o))
      throw bad(`${kind} needs a value`, ['ops', i, 'value']);
    if (kind === 'insert' && 'index' in o) {
      const ix = o['index'];
      if (typeof ix !== 'number' || !Number.isInteger(ix) || ix < 0)
        throw bad('index must be an integer >= 0', ['ops', i, 'index']);
    }
    ops.push(o as unknown as DocOp);
  });
  if (estimateDocOpsBytes(ops) > TIMELINE_APPLY_MAX_BYTES)
    throw bad(`the ops hold more than ${TIMELINE_APPLY_MAX_BYTES / (1024 * 1024)} MB`, ['ops']);
  return ops;
}

function timelineFileOf(docs: TimelineDocs | null, name: unknown): TimelineDocFile {
  if (typeof name !== 'string' || name === '') throw bad('expected a timeline name', ['name']);
  if (!docs) throw createApiError('noEditor', NOT_READY);
  const f = docs.files.get(name);
  if (!f) {
    const names = byName(docs).map((x) => x.name);
    throw bad(
      `no timeline "${name}" (timelines/${name}.timeline.json); timeline.list shows ${names.length === 0 ? 'none' : names.join(', ')}; timeline.create makes one`,
      ['name'],
      { names },
    );
  }
  if (!f.history) {
    const why = f.disk?.problems.slice(0, 3).join('; ') ?? 'unknown';
    throw bad(
      `timeline "${name}" has no valid version to edit: the file on disk is ${f.disk?.status ?? 'unreadable'} (${why}); fix or delete the file`,
      ['name'],
      { status: f.disk?.status ?? 'unreadable', problems: f.disk?.problems.slice(0, 5) ?? [] },
    );
  }
  return f;
}

/**
 * `timeline.apply {name, ops, label?}` (decision 0029 §4): the ops as ONE undo step on the
 * editor's document, validated in full. Refusals (also written to the Console) are `invalid` +
 * `data.path` or `busy`; nothing applies. Returns the seq of the batch sent to the output.
 */
/** Refusals `applyChecked` already wrote to the Console (with their apply-time wording). */
const loggedRefusals = new WeakSet<object>();

export function timelineApply(
  docs: TimelineDocs | null,
  ed: EditorTimelineEditing,
  params: unknown,
): TimelineApplyResult {
  try {
    return applyChecked(docs, ed, params);
  } catch (e) {
    // every refusal goes to the Console once (0029 §4), the shape / name ones too
    if (docs && !(typeof e === 'object' && e !== null && loggedRefusals.has(e))) {
      const p = isRecord(params) ? params : {};
      const label = typeof p['label'] === 'string' && p['label'] !== '' ? p['label'] : null;
      const name = typeof p['name'] === 'string' && p['name'] !== '' ? p['name'] : '?';
      const msg = e instanceof Error ? e.message : String(e);
      docs.deps.log(
        'warn',
        `${label ?? DEFAULT_TIMELINE_EDIT_LABEL} was not applied to timeline ${name}: ${msg}`,
      );
    }
    throw e;
  }
}

function applyChecked(
  docs: TimelineDocs | null,
  ed: EditorTimelineEditing,
  params: unknown,
): TimelineApplyResult {
  const p = isRecord(params) ? params : {};
  const ops = parseTimelineApplyOps(p['ops']);
  const label = p['label'];
  if (label !== undefined && (typeof label !== 'string' || label.trim() === ''))
    throw bad('label must be a non-empty string', ['label']);
  if (typeof label === 'string' && label.length > TIMELINE_APPLY_MAX_LABEL)
    throw bad(`label is at most ${TIMELINE_APPLY_MAX_LABEL} characters (got ${label.length})`, [
      'label',
    ]);
  // the label is kept in the undo step: it counts toward the call's bytes (values are cached)
  if (
    typeof label === 'string' &&
    estimateDocOpsBytes(ops) + 16 + 2 * label.length > TIMELINE_APPLY_MAX_BYTES
  )
    throw bad(`the ops and label hold more than ${TIMELINE_APPLY_MAX_BYTES / (1024 * 1024)} MB`, [
      'ops',
    ]);
  const f = timelineFileOf(docs, p['name']);
  assertReady(ed);
  const name = f.name;
  const what = typeof label === 'string' ? label : DEFAULT_TIMELINE_EDIT_LABEL;
  const refuse = (e: ReturnType<typeof createApiError>) => {
    docs!.deps.log('warn', `${what} was not applied to timeline ${name}: ${e.message}`);
    loggedRefusals.add(e);
    return e;
  };
  if (f.history!.tx !== null)
    throw refuse(
      createApiError('busy', `timeline "${name}" is being edited by a drag: try again`, {
        reason: 'a drag is open on this timeline',
      }),
    );
  // the result must still fit a timeline file (main refuses to write more than 16 MB): refused
  // here, before it applies, not by every autosave after it
  const pre = applyDocOps(f.history!.doc, ops);
  if (pre.ok) {
    // S1c (0021 G): the tracks on live-output params stay as they were
    if (outputTracksChanged(f.history!.doc, pre.doc, docs!.deps.canonicalParam))
      throw refuse(outputRefusal(`timeline "${name}", a track on a live-output param`));
    const bytes = timelineFileBytesNearLimit(pre.doc);
    if (bytes !== null && bytes > MAX_TIMELINE_FILE_BYTES) {
      const mb = (n: number) => String(Math.round((n / (1024 * 1024)) * 10) / 10);
      throw refuse(
        bad(
          `the timeline file would be ${mb(bytes)} MB, larger than the ${mb(MAX_TIMELINE_FILE_BYTES)} MB limit`,
          ['ops'],
          { problems: [{ path: '$', message: `larger than ${mb(MAX_TIMELINE_FILE_BYTES)} MB` }] },
        ),
      );
    }
  }
  const r = editTimelineDoc(docs!, name, ops, what);
  if (!r.ok) {
    const e = r.error;
    if (e.reason === 'busy')
      throw refuse(
        createApiError('busy', `timeline "${name}": ${e.message}`, { reason: e.message }),
      );
    if (e.reason === 'op')
      throw refuse(
        bad(
          `op ${e.opIndex} does not apply at ${JSON.stringify(e.path)}: ${e.message}`,
          ['ops', e.opIndex],
          { opPath: [...e.path], detail: e.message },
        ),
      );
    const problems = e.problems.slice(0, 5).map((x) => ({ path: x.path, message: x.message }));
    throw refuse(
      bad(
        `the timeline would not be valid: ${problems.map((x) => `${x.path}: ${x.message}`).join('; ')}`,
        ['ops'],
        { problems, problemCount: e.problems.length },
      ),
    );
  }
  return { seq: ed.seq(), opCount: r.ops.length };
}

const positiveInt = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v > 0;

/** `timeline.create {name, duration?, displayRate?}`: the file through main, then its document. */
export async function timelineCreate(
  docs: TimelineDocs | null,
  ed: EditorTimelineEditing,
  params: unknown,
): Promise<TimelineCreateResult> {
  const p = isRecord(params) ? params : {};
  const name = p['name'];
  if (!isTimelineName(name))
    throw bad(
      'name must be letters, digits, "-" or "_" (timelines/<name>.timeline.json; not a reserved device name)',
      ['name'],
    );
  const opts: TimelineCreateOptions = {};
  if (p['duration'] !== undefined) {
    if (!positiveInt(p['duration']))
      throw bad('duration must be a positive whole number of display frames', ['duration']);
    opts.duration = p['duration'];
  }
  const rate = p['displayRate'];
  if (rate !== undefined) {
    if (!isRecord(rate) || !positiveInt(rate['num']) || !positiveInt(rate['den']))
      throw bad('displayRate must be {num, den} (positive integers)', ['displayRate']);
    opts.displayRate = { num: rate['num'], den: rate['den'] };
  }
  if (!docs) throw createApiError('noEditor', NOT_READY);
  if (docs.files.has(name))
    throw bad(`timeline "${name}" already exists (timeline.apply edits it)`, ['name']);
  assertReady(ed);
  try {
    await ed.create(name, opts);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    docs.deps.log('warn', `timeline.create ${name} failed: ${msg}`);
    throw bad(
      `could not create timeline "${name}": ${msg.replace(/^Error invoking remote method '[^']*': (Error: )?/, '')}`,
      ['name'],
    );
  }
  // learn the new file now (main also pushes it; an older snapshot is dropped by its seq)
  if (docs.deps.get) applyTimelineSnapshot(docs, await docs.deps.get());
  return { seq: ed.seq(), name };
}

/** Registers `timeline.list` / `get` / `apply` / `create` on the editor's registry. Returns unregister. */
export function registerEditorTimelineHandlers(
  api: ApiHandlerRegistry,
  src: EditorTimelineSources = getTimelineDocs,
  ed: EditorTimelineEditing = editorTimelineEditing,
): () => void {
  const offs = [
    registerApiHandler(api, 'timeline.list', () => timelineList(src())),
    registerApiHandler(api, 'timeline.get', (p) => timelineGet(src(), p)),
    registerApiHandler(api, 'timeline.apply', (p) => timelineApply(src(), ed, p)),
    registerApiHandler(api, 'timeline.create', (p) => timelineCreate(src(), ed, p)),
  ];
  return () => {
    for (const off of offs) off();
  };
}
