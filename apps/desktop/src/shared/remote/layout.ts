/**
 * F5-4: the iPhone remote layout `<project>/remote.json` (pure). Controls bind to param ids (the
 * same global ids as the MIDI slot targets); whether an id exists / is `midi: true` is judged later
 * (F5-3a), not here. `parseRemoteLayout` names the failing path in the file; the default layout is
 * built from the MIDI default slots when no file exists; presets (Q3 (a)) are named sets of the
 * layout's param values stored in the same file. Plain data + functions.
 */

export const REMOTE_LAYOUT_KIND = 'render-riff.remote';
export const REMOTE_LAYOUT_VERSION = 1;
export const REMOTE_LAYOUT_FILE = 'remote.json';
/** Size limit checked on disk before reading. */
export const MAX_REMOTE_LAYOUT_BYTES = 256 * 1024;
export const MAX_REMOTE_PAGES = 16;
export const MAX_REMOTE_CONTROLS_PER_PAGE = 64;
export const MAX_REMOTE_PRESETS = 64;

export type RemoteValue = number | boolean | string;

/**
 * F5-R1 (A4, plan "固定のコントロール"): the trigger params the phone always shows as its fixed
 * Play / Stop / Restart row, whether or not the layout has them (the editor's play toggle, stop and
 * the output restart). The phone has the same list (apps/ios/src/remote/model.ts `FIXED_PRESS`).
 */
export const REMOTE_FIXED_PRESS = ['play.toggle', 'play.stop', 'scene.restart'] as const;

export type RemoteControl =
  | { type: 'fader'; param: string; label?: string }
  | { type: 'xy'; x: string; y: string; label?: string }
  | { type: 'toggle'; param: string; label?: string }
  | { type: 'button'; param: string; label?: string };

export type RemotePage = { name: string; controls: RemoteControl[] };
export type RemotePreset = { name: string; values: Record<string, RemoteValue> };
export type RemoteLayout = { pages: RemotePage[]; presets: RemotePreset[] };

/**
 * F5-4 / F5-3b: the layout main serves (main/remote-layout-file.ts state; the output reads it over
 * `remote-layout:get` / `remote-layout:changed`).
 */
export type RemoteLayoutState = {
  layout: RemoteLayout;
  /** 'file' = the last good remote.json; 'default' = built from the MIDI slots. */
  source: 'file' | 'default';
  /** Why the newest remote.json was not used (empty when it was). */
  problems: string[];
  /** Bumped on every change of layout / problems (main revision). */
  rev: number;
};

export type RemoteLayoutError = { path: string; message: string };
export type RemoteLayoutParse =
  { ok: true; layout: RemoteLayout } | { ok: false; errors: RemoteLayoutError[] };

const PARAM_ID = /^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)+$/;
const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Every param id a control binds to, in order (xy: x then y). */
export function controlParams(c: RemoteControl): string[] {
  return c.type === 'xy' ? [c.x, c.y] : [c.param];
}

/** Distinct param ids of the whole layout, first-seen order. */
export function layoutParams(layout: RemoteLayout): string[] {
  const seen = new Set<string>();
  for (const p of layout.pages)
    for (const c of p.controls) for (const id of controlParams(c)) seen.add(id);
  return [...seen];
}

export function parseRemoteLayout(text: string): RemoteLayoutParse {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (e) {
    return { ok: false, errors: [{ path: '$', message: `not JSON (${(e as Error).message})` }] };
  }
  return validateRemoteLayout(json);
}

export function validateRemoteLayout(json: unknown): RemoteLayoutParse {
  const errors: RemoteLayoutError[] = [];
  const err = (path: string, message: string) => errors.push({ path, message });
  if (!isObj(json)) return { ok: false, errors: [{ path: '$', message: 'must be an object' }] };
  if (json.kind !== REMOTE_LAYOUT_KIND) err('kind', `must be "${REMOTE_LAYOUT_KIND}"`);
  if (json.version !== REMOTE_LAYOUT_VERSION) err('version', `must be ${REMOTE_LAYOUT_VERSION}`);

  const paramId = (v: unknown, path: string): string | null => {
    if (typeof v !== 'string' || !PARAM_ID.test(v)) {
      err(path, 'must be a param id like "namespace.param"');
      return null;
    }
    return v;
  };

  const pages: RemotePage[] = [];
  if (!Array.isArray(json.pages)) err('pages', 'must be an array');
  else {
    if (json.pages.length > MAX_REMOTE_PAGES) err('pages', `at most ${MAX_REMOTE_PAGES} pages`);
    json.pages.slice(0, MAX_REMOTE_PAGES).forEach((p, i) => {
      const pp = `pages[${i}]`;
      if (!isObj(p)) return err(pp, 'must be an object');
      if (typeof p.name !== 'string' || p.name === '')
        err(`${pp}.name`, 'must be a non-empty string');
      const controls: RemoteControl[] = [];
      if (!Array.isArray(p.controls)) err(`${pp}.controls`, 'must be an array');
      else {
        if (p.controls.length > MAX_REMOTE_CONTROLS_PER_PAGE)
          err(`${pp}.controls`, `at most ${MAX_REMOTE_CONTROLS_PER_PAGE} controls`);
        p.controls.slice(0, MAX_REMOTE_CONTROLS_PER_PAGE).forEach((c, j) => {
          const cp = `${pp}.controls[${j}]`;
          if (!isObj(c)) return err(cp, 'must be an object');
          let label: string | undefined;
          if (c.label !== undefined) {
            if (typeof c.label === 'string') label = c.label;
            else err(`${cp}.label`, 'must be a string');
          }
          const withLabel = <T extends RemoteControl>(x: T): T =>
            label === undefined ? x : { ...x, label };
          switch (c.type) {
            case 'fader':
            case 'toggle':
            case 'button': {
              const param = paramId(c.param, `${cp}.param`);
              if (param !== null) controls.push(withLabel({ type: c.type, param }));
              break;
            }
            case 'xy': {
              const x = paramId(c.x, `${cp}.x`);
              const y = paramId(c.y, `${cp}.y`);
              if (x !== null && y !== null) controls.push(withLabel({ type: 'xy', x, y }));
              break;
            }
            default:
              err(`${cp}.type`, 'must be "fader", "xy", "toggle" or "button"');
          }
        });
      }
      pages.push({ name: typeof p.name === 'string' ? p.name : '', controls });
    });
  }

  const presets: RemotePreset[] = [];
  if (json.presets !== undefined) {
    if (!Array.isArray(json.presets)) err('presets', 'must be an array');
    else {
      if (json.presets.length > MAX_REMOTE_PRESETS)
        err('presets', `at most ${MAX_REMOTE_PRESETS} presets`);
      const names = new Set<string>();
      json.presets.slice(0, MAX_REMOTE_PRESETS).forEach((p, i) => {
        const pp = `presets[${i}]`;
        if (!isObj(p)) return err(pp, 'must be an object');
        if (typeof p.name !== 'string' || p.name === '')
          err(`${pp}.name`, 'must be a non-empty string');
        else if (names.has(p.name)) err(`${pp}.name`, `duplicate preset name "${p.name}"`);
        else names.add(p.name);
        const values: Record<string, RemoteValue> = {};
        if (!isObj(p.values)) err(`${pp}.values`, 'must be an object of param id -> value');
        else
          for (const [id, v] of Object.entries(p.values)) {
            if (!PARAM_ID.test(id)) err(`${pp}.values.${id}`, 'key must be a param id');
            else if (
              typeof v === 'number'
                ? !Number.isFinite(v)
                : typeof v !== 'boolean' && typeof v !== 'string'
            )
              err(`${pp}.values.${id}`, 'must be a finite number, boolean or string');
            else values[id] = v as RemoteValue;
          }
        presets.push({ name: typeof p.name === 'string' ? p.name : '', values });
      });
    }
  }

  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, layout: { pages, presets } };
}

export function serializeRemoteLayout(layout: RemoteLayout): string {
  const out: Record<string, unknown> = {
    kind: REMOTE_LAYOUT_KIND,
    version: REMOTE_LAYOUT_VERSION,
    pages: layout.pages,
  };
  if (layout.presets.length > 0) out.presets = layout.presets;
  return `${JSON.stringify(out, null, 2)}\n`;
}

/** Params of the MIDI defaults that are not a plain 0..1 fader (judged by id, no registry here). */
const DEFAULT_KIND: Record<string, 'toggle' | 'button'> = {
  'field.enabled': 'toggle',
  'camera.fitMode': 'toggle',
  'camera.orientationMode': 'toggle',
  'panic.mode': 'toggle',
  'particles.reset': 'button',
  'scene.restart': 'button',
};

/**
 * The layout used when there is no remote.json: one page "MIDI" with a control per bound slot of
 * the MIDI default mapping (duplicates once). The file is never written for this.
 */
export function defaultRemoteLayout(slots: readonly (string | null)[]): RemoteLayout {
  const seen = new Set<string>();
  const controls: RemoteControl[] = [];
  for (const id of slots) {
    if (id === null || seen.has(id)) continue;
    seen.add(id);
    const t = DEFAULT_KIND[id];
    controls.push(t ? { type: t, param: id } : { type: 'fader', param: id });
  }
  return { pages: [{ name: 'MIDI', controls }], presets: [] };
}

/**
 * M4R: the params `<p.from>...` are `<p.to>...` now (a material or post file was renamed): every
 * control and preset value that names one, in the JSON of a layout as the file has it (keys this
 * build does not know stay). `ids`: the old ids found. A preset with a value for both names keeps
 * the renamed one's.
 */
export function withRenamedRemoteParams(
  json: Record<string, unknown>,
  p: { from: string; to: string },
): { json: Record<string, unknown>; ids: string[] } {
  const ids = new Set<string>();
  const moved = (id: string): string => {
    if (!id.startsWith(p.from)) return id;
    ids.add(id);
    return p.to + id.slice(p.from.length);
  };
  const each = (list: unknown, fn: (x: Record<string, unknown>) => unknown): unknown =>
    Array.isArray(list) ? list.map((x: unknown) => (isObj(x) ? fn(x) : x)) : list;
  const control = (c: Record<string, unknown>) => {
    const out = { ...c };
    for (const k of ['param', 'x', 'y']) if (typeof out[k] === 'string') out[k] = moved(out[k]);
    return out;
  };
  const preset = (x: Record<string, unknown>) => {
    if (!isObj(x['values'])) return x;
    const all = Object.entries(x['values']);
    const taken = new Set(all.filter(([id]) => id.startsWith(p.from)).map(([id]) => moved(id)));
    const kept = all.filter(([id]) => !taken.has(id));
    return { ...x, values: Object.fromEntries(kept.map(([id, v]) => [moved(id), v])) };
  };
  const out = { ...json };
  if ('pages' in json)
    out['pages'] = each(json['pages'], (x) => ({ ...x, controls: each(x['controls'], control) }));
  if ('presets' in json) out['presets'] = each(json['presets'], preset);
  return { json: out, ids: [...ids] };
}

export type PresetApply = {
  /** Values to write: only params the layout has. */
  values: Record<string, RemoteValue>;
  /** Ids in the preset that the layout does not have (not written). */
  unknown: string[];
};

export function applyPreset(layout: RemoteLayout, preset: RemotePreset): PresetApply {
  const inLayout = new Set(layoutParams(layout));
  const values: Record<string, RemoteValue> = {};
  const unknown: string[] = [];
  for (const [id, v] of Object.entries(preset.values)) {
    if (inLayout.has(id)) values[id] = v;
    else unknown.push(id);
  }
  return { values, unknown };
}

/** The values of every layout param that `read` knows (undefined = unknown, left out). */
export function capturePreset(
  layout: RemoteLayout,
  name: string,
  read: (id: string) => RemoteValue | undefined,
): RemotePreset {
  const values: Record<string, RemoteValue> = {};
  for (const id of layoutParams(layout)) {
    const v = read(id);
    if (v !== undefined) values[id] = v;
  }
  return { name, values };
}

/** A layout with `preset` added, or replacing the one of the same name (position kept). */
export function withPreset(layout: RemoteLayout, preset: RemotePreset): RemoteLayout {
  const i = layout.presets.findIndex((p) => p.name === preset.name);
  const presets =
    i < 0 ? [...layout.presets, preset] : layout.presets.map((p, k) => (k === i ? preset : p));
  return { ...layout, presets };
}

export function withoutPreset(layout: RemoteLayout, name: string): RemoteLayout {
  return { ...layout, presets: layout.presets.filter((p) => p.name !== name) };
}
