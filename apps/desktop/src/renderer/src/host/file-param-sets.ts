/**
 * G5P3, M3a: the live params that come from project files: one ParamSet per post pass
 * (`post.<id>.*`, post-passes.ts) and per material (`material.<id>.*`, material-live.ts), in the
 * registry of the host post params, so MIDI, timelines, `params.set` and the session values reach
 * them as they reach `bloom.*`. They come and go while the app runs, so whoever keeps a registry of
 * its own follows them (`followFileParamSets`).
 *
 * Values: declared default < file < live. A param's `default` in its set is the file's value, so an
 * edit of the file writes only the params whose value it changed (`reschemaParamSet`) and a reset
 * goes back to the file. A param the editor drags keeps its live value then (`dragged`): the edit
 * may be the save of the drag before. Plain data + functions.
 */
import {
  coerce,
  createParamSet,
  liveParamValue,
  registerParamSet,
  reschemaParamSet,
  resetParams,
  sameValue,
  setParamAny,
  type ParamRegistry,
  type ParamSchema,
  type ParamSet,
  type ParamValue,
} from '@render-riff/params';

export type FileParamSets = {
  readonly sets: Set<ParamSet>;
  /** Moves when an id starts or stops to resolve (a set came, went or got other params). */
  revision: number;
  readonly listeners: Set<() => void>;
  /** Global ids the editor drags now (command `param.drag`). */
  readonly dragged: Set<string>;
};

/** Where they live (the host's `PostParams`). */
export type FileParamHost = { readonly registry: ParamRegistry; readonly files: FileParamSets };

export const createFileParamSets = (): FileParamSets => ({
  sets: new Set(),
  revision: 0,
  listeners: new Set(),
  dragged: new Set(),
});

/** The editor begins or ends to drag these params. */
export function dragFileParams(files: FileParamSets, ids: readonly string[], on: boolean): void {
  for (const id of ids)
    if (on) files.dragged.add(id);
    else files.dragged.delete(id);
}

/** Register the params of one file. Returns the removal. */
export function addFileParamSet(h: FileParamHost, set: ParamSet): () => void {
  const unregister = registerParamSet(h.registry, set);
  h.files.sets.add(set);
  noteFileParamSets(h);
  return () => {
    if (!h.files.sets.delete(set)) return;
    unregister();
    noteFileParamSets(h);
  };
}

/** The sets or their params changed. */
function noteFileParamSets(h: FileParamHost): void {
  h.files.revision++;
  for (const l of [...h.files.listeners]) l();
}

/** `material.<id>.*` / `post.<id>.*`: the value lives in a set of `FileParamSets`, nowhere else. */
export const isFileParamId = (id: string): boolean => /^(material|post)\./.test(id);

/** M4R: the values of `set` that are not the file's, by param id (of a held one: under the hold). */
export function movedValues(set: ParamSet): Map<string, ParamValue> {
  const out = new Map<string, ParamValue>();
  for (const d of set.schema.params) {
    const v = liveParamValue(set, d.id);
    const file = coerce(d, d.default); // as the set took it
    if (!file.ok || !sameValue(v, file.value)) out.set(d.id, v);
  }
  return out;
}

/**
 * M4R: the file of the params `<from>.*` is that of `<to>.*` now: the moved `values`, and those still
 * waiting in `saved` for their params, wait there under the new ids. `set` (the params `<to>.*`, null:
 * not there yet) takes those it has.
 */
export function moveFileValues(
  saved: Map<string, ParamValue>,
  from: string,
  to: string,
  values: ReadonlyMap<string, ParamValue>,
  set: ParamSet | null,
): void {
  const waiting = [...saved].filter(([id]) => id.startsWith(`${from}.`));
  for (const id of [...saved.keys()])
    if (id.startsWith(`${from}.`) || id.startsWith(`${to}.`)) saved.delete(id);
  for (const [id, v] of waiting) saved.set(to + id.slice(from.length), v);
  for (const [param, v] of values) saved.set(`${to}.${param}`, v);
  if (!set) return;
  resetParams(set); // what a file of that name had before
  for (const p of set.schema.params) resumeFileParam(saved, set, `${to}.${p.id}`);
}

/**
 * The live values of the files' params, into `into` (what a session saves). A value that is the
 * file's is none: saved, it would hide what the file says by the time it is read again. Of a held
 * param that is the value under the hold.
 */
export function liveFileValues(h: FileParamHost, into: Record<string, unknown>): void {
  for (const set of h.files.sets) {
    const moved = movedValues(set);
    for (const d of set.schema.params) {
      const id = `${set.id}.${d.id}`;
      if (moved.has(d.id)) into[id] = moved.get(d.id)!;
      else delete into[id];
    }
  }
}

/** Keep the files' sets registered in `into`, now and later. Returns the end of it. */
export function followFileParamSets(h: FileParamHost, into: ParamRegistry): () => void {
  const held = new Map<ParamSet, () => void>();
  const { sets, listeners } = h.files;
  const follow = () => {
    for (const [set, remove] of [...held])
      if (!sets.has(set)) {
        remove();
        held.delete(set);
      }
    for (const set of sets) if (!held.has(set)) held.set(set, registerParamSet(into, set));
  };
  follow();
  listeners.add(follow);
  return () => void listeners.delete(follow);
}

/** The live params of one file. */
export type FileParams = { params: ParamSet | null; removeParams: () => void };

const paramIds = (set: ParamSet): string[] => set.schema.params.map((p) => `${set.id}.${p.id}`);

/** The params of `e` are those of `schema` now: the global ids that came and those that went. */
export function takeFileParams(
  h: FileParamHost,
  e: FileParams,
  schema: ParamSchema,
): { set: ParamSet; added: string[]; lost: string[] } {
  const before = e.params ? paramIds(e.params) : [];
  if (e.params) {
    reschemaParamSet(e.params, schema, (id) => h.files.dragged.has(`${schema.id}.${id}`));
    noteFileParamSets(h);
  } else {
    e.params = createParamSet(schema);
    e.removeParams = addFileParamSet(h, e.params);
  }
  const now = paramIds(e.params);
  return {
    set: e.params,
    added: now.filter((id) => !before.includes(id)),
    lost: before.filter((id) => !now.includes(id)),
  };
}

/** Take the params of `e` out. Returns the global ids that went. */
export function dropFileParams(e: FileParams): string[] {
  const { params } = e;
  if (!params) return [];
  e.removeParams();
  e.params = null;
  return paramIds(params);
}

/** The value the previous page had for param `id` of `set` (once). */
export function resumeFileParam(saved: Map<string, ParamValue>, set: ParamSet, id: string): void {
  const v = saved.get(id);
  if (v === undefined) return;
  saved.delete(id);
  try {
    setParamAny(set, id.slice(set.id.length + 1), v);
  } catch (err) {
    console.warn(`[engine] session value ${id}: ${String(err)}`);
  }
}
