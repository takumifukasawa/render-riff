/**
 * F5-3a: the surface the iPhone remote shows (docs/plans/active/f5-iphone-control.md "何を見せるか",
 * wire shapes in packages/frame-format/README.md §4). Pure: built from the layout (`remote.json` or
 * the MIDI default) and the param declarations a `resolve` finds; no timers, no subscriptions.
 *
 * - A control is enabled only when every param it binds resolves, is `midi: true` (which the
 *   declaration check limits to scalars with a finite range) and fits the control: fader / xy take
 *   any of those, toggle a bool or enum, button a bool (a trigger: off -> on fires once). A disabled control carries its reason (`disabled`) and
 *   lands in `problems` (Remote panel / Console); its params are not writable.
 * - `n` is the SHOWN value, normalized. For a param the timeline holds (`held`, the `TL` mark) that
 *   is the timeline's value, not the base: a relative fader drag starts from what the device shows,
 *   so the first write (base = shown + delta) does not jump when a `liveOverride` track lets go.
 * - Values go out as diffs (`diffRemoteValues`): only params whose `n` or `held` changed.
 * - F5-R1: the fixed triggers (`REMOTE_FIXED_PRESS`: Play / Stop / Restart) are pressable and
 *   sent in every surface part, whether or not the layout has them (A4); one that does not resolve
 *   is left out without a problem line. Values over the control cap are split
 *   (`remoteValuesMessages`); values whose send failed are forgotten (`forgetRemoteValues`) so
 *   the next tick sends them again; a surface part over the cap is named (`remoteSurfaceOversize`).
 *
 * Plain data + functions.
 */
import {
  DEFAULT_MAX_CONTROL_PAYLOAD_BYTES,
  type RemoteControl as WireControl,
  type RemotePage as WirePage,
  type RemoteParamInfo,
  type RemoteSurfaceMessage,
  type RemoteValue as WireValue,
  type RemoteValuesMessage,
} from '@render-riff/frame-format';
import {
  heldParam,
  isMidiBindable,
  toNormalized,
  type ParamDecl,
  type ParamSet,
} from '@render-riff/params';
import {
  REMOTE_FIXED_PRESS,
  controlParams,
  type RemoteControl,
  type RemoteLayout,
} from '../../../shared/remote/layout';

/** A resolved, writable param of the surface. */
export type RemoteTarget = { id: string; set: ParamSet; param: string; decl: ParamDecl };

/** Global param id -> its set (the registry's `resolveParam`, or a wider lookup). */
export type RemoteResolve = (
  id: string,
) => { set: ParamSet; param: string; decl: ParamDecl } | null;

export type RemoteSurface = {
  rev: number;
  pages: WirePage[];
  /** Params of the enabled controls, first-seen order (values as of the build). */
  params: RemoteParamInfo[];
  presets: string[];
  /** The fixed triggers that resolved (`REMOTE_FIXED_PRESS` order): pressable, in every part. */
  fixed: string[];
  /** Params of enabled fader / xy / toggle controls: `writes` may set them. */
  writable: Map<string, RemoteTarget>;
  /** Params of enabled button controls: `press` may fire them. */
  pressable: Map<string, RemoteTarget>;
  /** Why an id of the layout is not usable (first reason seen). */
  reasons: Map<string, string>;
  /** One line per disabled control: `<page> / <type> <ids>: <reason>`. */
  problems: string[];
};

function controlProblem(
  c: RemoteControl,
  resolve: RemoteResolve,
  out: Map<string, RemoteTarget>,
): string | null {
  for (const id of controlParams(c)) {
    const r = resolve(id);
    if (!r) return `unknown param ${id}`;
    const d = r.decl;
    if (!isMidiBindable(d)) return `${id} is not midi: true`;
    if (c.type === 'toggle' && d.type !== 'bool' && d.type !== 'enum')
      return `a toggle needs a bool or enum param (${id} is ${d.type})`;
    if (c.type === 'button' && d.type !== 'bool')
      return `a button needs a bool param (${id} is ${d.type})`;
    out.set(id, { id, set: r.set, param: r.param, decl: d });
  }
  return null;
}

const shownN = (t: RemoteTarget): number => toNormalized(t.decl, t.set.vals[t.param]!);
const isHeld = (t: RemoteTarget): boolean => heldParam(t.set, t.param) !== undefined;

function paramInfo(t: RemoteTarget, label: string | undefined, trigger: boolean): RemoteParamInfo {
  const d = t.decl;
  const info: RemoteParamInfo = {
    id: t.id,
    label: label ?? d.label,
    type: trigger ? 'trigger' : d.type,
    n: shownN(t),
    held: isHeld(t),
  };
  if (d.type === 'float' || d.type === 'int') {
    info.min = d.min;
    info.max = d.max;
  } else if (d.type === 'enum') info.options = [...d.options];
  // key order of the wire table: id, label, type, min?, max?, options?, n, held
  const { n, held, ...head } = info;
  return { ...head, n, held };
}

export function buildRemoteSurface(
  layout: RemoteLayout,
  resolve: RemoteResolve,
  rev: number,
): RemoteSurface {
  const writable = new Map<string, RemoteTarget>();
  const pressable = new Map<string, RemoteTarget>();
  const reasons = new Map<string, string>();
  const problems: string[] = [];
  const order: RemoteTarget[] = [];
  const labels = new Map<string, string>();
  const seen = new Set<string>();
  const pages: WirePage[] = layout.pages.map((page) => ({
    name: page.name,
    controls: page.controls.map((c): WireControl => {
      const ids = controlParams(c);
      const found = new Map<string, RemoteTarget>();
      const why = controlProblem(c, resolve, found);
      if (why !== null) {
        problems.push(`${page.name} / ${c.type} ${ids.join(' ')}: ${why}`);
        for (const id of ids) if (!reasons.has(id)) reasons.set(id, why);
        return { type: c.type, params: ids, disabled: why };
      }
      for (const t of found.values()) {
        (c.type === 'button' ? pressable : writable).set(t.id, t);
        if (!seen.has(t.id)) {
          seen.add(t.id);
          order.push(t);
        }
      }
      if (c.label !== undefined && c.type !== 'xy' && !labels.has(c.param))
        labels.set(c.param, c.label);
      return { type: c.type, params: ids };
    }),
  }));
  const fixed: string[] = [];
  for (const id of REMOTE_FIXED_PRESS) {
    const r = resolve(id);
    if (!r || r.decl.type !== 'bool' || !isMidiBindable(r.decl)) continue;
    fixed.push(id);
    if (!pressable.has(id)) pressable.set(id, { id, set: r.set, param: r.param, decl: r.decl });
    if (!seen.has(id)) {
      seen.add(id);
      order.push(pressable.get(id)!);
    }
  }
  const params = order.map((t) =>
    paramInfo(t, labels.get(t.id), pressable.has(t.id) && !writable.has(t.id)),
  );
  for (const id of seen) reasons.delete(id); // usable through another control
  return {
    rev,
    pages,
    params,
    presets: layout.presets.map((p) => p.name),
    fixed,
    writable,
    pressable,
    reasons,
    problems,
  };
}

const utf8 = new TextEncoder();
const byteLength = (m: RemoteSurfaceMessage | RemoteValuesMessage): number =>
  utf8.encode(JSON.stringify(m)).length;

function surfacePart(s: RemoteSurface, pages: WirePage[]): RemoteSurfaceMessage {
  const ids = new Set<string>(s.fixed);
  for (const p of pages)
    for (const c of p.controls) if (!c.disabled) for (const id of c.params) ids.add(id);
  return {
    kind: 'remoteSurface',
    rev: s.rev,
    part: 0,
    parts: 1,
    pages,
    params: s.params.filter((p) => ids.has(p.id)),
    presets: s.presets,
  };
}

/**
 * The `remoteSurface` messages for `s`: one, or (when one would pass `maxBytes`) parts of whole
 * pages, each with the params its pages use. A single page over the limit still goes alone.
 */
export function remoteSurfaceMessages(
  s: RemoteSurface,
  maxBytes: number = DEFAULT_MAX_CONTROL_PAYLOAD_BYTES,
): RemoteSurfaceMessage[] {
  const whole = surfacePart(s, s.pages);
  if (s.pages.length <= 1 || byteLength(whole) <= maxBytes) return [whole];
  const groups: WirePage[][] = [];
  let cur: WirePage[] = [];
  for (const page of s.pages) {
    if (cur.length > 0 && byteLength(surfacePart(s, [...cur, page])) > maxBytes) {
      groups.push(cur);
      cur = [];
    }
    cur.push(page);
  }
  groups.push(cur);
  return groups.map((g, i) => ({ ...surfacePart(s, g), part: i, parts: groups.length }));
}

/** The last `n` / `held` sent per param (seeded from the surface the device got). */
export type RemoteValueState = { last: Map<string, { n: number; held: boolean }> };

export function createRemoteValueState(s: RemoteSurface): RemoteValueState {
  return { last: new Map(s.params.map((p) => [p.id, { n: p.n, held: p.held }])) };
}

const surfaceTarget = (s: RemoteSurface, id: string): RemoteTarget | undefined =>
  s.writable.get(id) ?? s.pressable.get(id);

/** The params whose shown value or hold changed since the last call; records what it returns. */
export function diffRemoteValues(st: RemoteValueState, s: RemoteSurface): WireValue[] {
  const out: WireValue[] = [];
  for (const p of s.params) {
    const t = surfaceTarget(s, p.id);
    if (!t) continue;
    const n = shownN(t);
    const held = isHeld(t);
    const last = st.last.get(p.id);
    if (last && last.n === n && last.held === held) continue;
    st.last.set(p.id, { n, held });
    out.push({ id: p.id, n, held });
  }
  return out;
}

/** The values of a send that failed: the next `diffRemoteValues` reports them again. */
export function forgetRemoteValues(st: RemoteValueState, values: readonly WireValue[]): void {
  for (const v of values) st.last.delete(v.id);
}

/** The surface parts over `maxBytes` (a single page too large to split): `part: bytes` lines. */
export function remoteSurfaceOversize(
  msgs: readonly RemoteSurfaceMessage[],
  maxBytes: number = DEFAULT_MAX_CONTROL_PAYLOAD_BYTES,
): string[] {
  const out: string[] = [];
  for (const m of msgs) {
    const n = byteLength(m);
    if (n > maxBytes)
      out.push(
        `surface part ${m.part + 1}/${m.parts} (pages ${m.pages.map((p) => p.name).join(', ')}) is ${n} bytes, over the ${maxBytes} byte cap: split it into smaller pages`,
      );
  }
  return out;
}

/** `remoteValuesMessage`, split so each message stays under `maxBytes` (same rev / seq). */
export function remoteValuesMessages(
  s: RemoteSurface,
  seq: number,
  values: WireValue[],
  maxBytes: number = DEFAULT_MAX_CONTROL_PAYLOAD_BYTES,
): RemoteValuesMessage[] {
  const head = utf8.encode(JSON.stringify(remoteValuesMessage(s, seq, []))).length;
  const out: RemoteValuesMessage[] = [];
  let cur: WireValue[] = [];
  let bytes = head;
  for (const v of values) {
    const n = utf8.encode(JSON.stringify(v)).length + 1; // + the comma
    if (cur.length > 0 && bytes + n > maxBytes) {
      out.push(remoteValuesMessage(s, seq, cur));
      cur = [];
      bytes = head;
    }
    cur.push(v);
    bytes += n;
  }
  out.push(remoteValuesMessage(s, seq, cur));
  return out;
}

export function remoteValuesMessage(
  s: RemoteSurface,
  seq: number,
  values: WireValue[],
): RemoteValuesMessage {
  return { kind: 'remoteValues', rev: s.rev, seq, values };
}
