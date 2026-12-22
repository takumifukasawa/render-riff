// Pure model of the iPhone remote screen (F5-5b). No React, no Capacitor: every function takes a
// model and returns a new one, so the rules (stale / unsupported, local value wins while touched,
// relative drag, input batching) are tested with plain vitest.
import type {
  RemoteAction,
  RemoteInputMessage,
  RemoteOpenMessage,
  RemotePage,
  RemoteParamInfo,
  RemoteSurfaceMessage,
  RemoteValuesMessage,
} from '@render-riff/frame-format';

/** No message from the Mac for this long while connected: show "stale", stop sending. */
export const STALE_MS = 3000;
/** No reply to `remoteOpen` for this long: "Mac unsupported". */
export const UNSUPPORTED_MS = 2000;
/** After release, a local value that the Mac never acknowledged is dropped after this long. */
export const LOCAL_EXPIRE_MS = 1000;

export type Surface = {
  rev: number;
  pages: RemotePage[];
  params: Record<string, RemoteParamInfo>;
  presets: string[];
};

type LocalValue = {
  n: number;
  touching: boolean;
  /** seq of the input that carried the last write; null = not sent yet. */
  waitSeq: number | null;
  releasedAt: number | null;
};

export type RemoteModel = {
  link: boolean;
  openedAt: number | null;
  /** Any surface / values message was received since the last `opened`. */
  heard: boolean;
  lastRxAt: number;
  surface: Surface | null;
  partial: { rev: number; parts: number; got: Record<number, RemoteSurfaceMessage> } | null;
  values: Record<string, { n: number; held: boolean }>;
  ackedSeq: number;
  seq: number;
  locked: boolean;
  local: Record<string, LocalValue>;
  pending: { writes: Record<string, number>; press: string[]; actions: RemoteAction[] };
};

export type RemoteMode = 'disconnected' | 'unsupported' | 'waiting' | 'stale' | 'live';

/**
 * The status line per mode. `unsupported` (no reply to `remoteOpen`): the Mac answers only while
 * its output window holds the frame port, i.e. Stage 3 is open there (F5-7; plan decision
 * 2026-12-22), or the Mac app is too old.
 */
export const MODE_TEXT: Record<RemoteMode, string> = {
  disconnected: 'Disconnected: waiting for the Mac',
  unsupported: 'No Mac output: open Stage 3 on the Mac (or update the Mac app)',
  waiting: 'Waiting for the Mac...',
  stale: 'Stale: no data from the Mac',
  live: 'Live',
};

const emptyPending = (): RemoteModel['pending'] => ({ writes: {}, press: [], actions: [] });

export function createRemoteModel(): RemoteModel {
  return {
    link: false,
    openedAt: null,
    heard: false,
    lastRxAt: 0,
    surface: null,
    partial: null,
    values: {},
    ackedSeq: 0,
    seq: 0,
    locked: false,
    local: {},
    pending: emptyPending(),
  };
}

export const clamp01 = (x: number): number =>
  Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : 0;

/** The link came up or went down. Down: unsent input and touch state are dropped (never resent). */
export function setLink(m: RemoteModel, connected: boolean, now: number): RemoteModel {
  if (connected === m.link) return m;
  if (!connected) return { ...m, link: false, local: {}, pending: emptyPending() };
  return { ...m, link: true, lastRxAt: now, heard: false, openedAt: now };
}

/** The remote screen was opened (the caller sends `remoteOpen`). Restarts the "unsupported" timer. */
export function markOpened(m: RemoteModel, now: number): RemoteModel {
  return { ...m, openedAt: now, heard: false, lastRxAt: now };
}

export function openMessage(open: boolean): RemoteOpenMessage {
  return { kind: 'remoteOpen', open };
}

/** Anything arrived from the Mac (ping included). */
export function noteRx(m: RemoteModel, now: number): RemoteModel {
  return { ...m, lastRxAt: now };
}

export function receive(
  m: RemoteModel,
  msg: RemoteSurfaceMessage | RemoteValuesMessage,
  now: number,
): RemoteModel {
  const base = { ...m, heard: true, lastRxAt: now };
  if (msg.kind === 'remoteValues') return receiveValues(base, msg);
  return receiveSurface(base, msg);
}

function receiveSurface(m: RemoteModel, msg: RemoteSurfaceMessage): RemoteModel {
  const parts = Math.max(1, msg.parts);
  const prev =
    m.partial && m.partial.rev === msg.rev && m.partial.parts === parts ? m.partial : null;
  const partial = { rev: msg.rev, parts, got: { ...(prev?.got ?? {}), [msg.part]: msg } };
  for (let i = 0; i < parts; i++) if (!partial.got[i]) return { ...m, partial };
  const list = Array.from({ length: parts }, (_, i) => partial.got[i]!);
  const params: Record<string, RemoteParamInfo> = {};
  const values: RemoteModel['values'] = {};
  for (const p of list.flatMap((s) => s.params)) {
    params[p.id] = p;
    values[p.id] = { n: p.n, held: p.held };
  }
  const surface: Surface = {
    rev: msg.rev,
    pages: list.flatMap((s) => s.pages),
    params,
    presets: list[0]!.presets,
  };
  // A new surface replaces everything: local values and unsent input refer to the old one.
  return { ...m, surface, partial: null, values, local: {}, pending: emptyPending() };
}

function receiveValues(m: RemoteModel, msg: RemoteValuesMessage): RemoteModel {
  if (!m.surface || msg.rev !== m.surface.rev) return m;
  const values = { ...m.values };
  for (const v of msg.values) values[v.id] = { n: v.n, held: v.held };
  const ackedSeq = Math.max(m.ackedSeq, msg.seq);
  const local: Record<string, LocalValue> = {};
  for (const [id, l] of Object.entries(m.local)) {
    // Released and acknowledged: follow the Mac again.
    if (!l.touching && l.waitSeq !== null && ackedSeq >= l.waitSeq) continue;
    local[id] = l;
  }
  return { ...m, values, ackedSeq, local };
}

export function mode(m: RemoteModel, now: number): RemoteMode {
  if (!m.link) return 'disconnected';
  if (!m.surface) {
    if (!m.heard && m.openedAt !== null && now - m.openedAt >= UNSUPPORTED_MS) return 'unsupported';
    return 'waiting';
  }
  return now - m.lastRxAt > STALE_MS ? 'stale' : 'live';
}

export const canSend = (m: RemoteModel, now: number): boolean =>
  !m.locked && mode(m, now) === 'live';

export function setLocked(m: RemoteModel, locked: boolean): RemoteModel {
  if (!locked) return { ...m, locked };
  // Locking drops whatever is unsent and ends any touch.
  return { ...m, locked, local: {}, pending: emptyPending() };
}

/** Shown value: the local one while touched (and until the Mac acknowledges it), else the Mac's. */
export function displayN(m: RemoteModel, id: string): number {
  const l = m.local[id];
  if (l && (l.touching || l.waitSeq === null || m.ackedSeq < l.waitSeq)) return l.n;
  return m.values[id]?.n ?? m.surface?.params[id]?.n ?? 0;
}

export const isHeld = (m: RemoteModel, id: string): boolean => m.values[id]?.held ?? false;

export function touchStart(m: RemoteModel, ids: string[], now: number): RemoteModel {
  if (!canSend(m, now)) return m;
  const local = { ...m.local };
  for (const id of ids)
    local[id] = { n: displayN(m, id), touching: true, waitSeq: null, releasedAt: null };
  return { ...m, local };
}

/** Queue a write; only meaningful between touchStart and touchEnd. */
export function touchMove(
  m: RemoteModel,
  writes: Record<string, number>,
  now: number,
): RemoteModel {
  if (!canSend(m, now)) return m;
  const local = { ...m.local };
  const pw = { ...m.pending.writes };
  for (const [id, raw] of Object.entries(writes)) {
    const l = local[id];
    if (!l?.touching) continue;
    const n = snapN(m.surface?.params[id], clamp01(raw));
    local[id] = { ...l, n, waitSeq: null };
    pw[id] = n;
  }
  return { ...m, local, pending: { ...m.pending, writes: pw } };
}

export function touchEnd(m: RemoteModel, ids: string[], now: number): RemoteModel {
  const local = { ...m.local };
  for (const id of ids) {
    const l = local[id];
    if (!l) continue;
    if (l.waitSeq === null && !(id in m.pending.writes)) delete local[id];
    else local[id] = { ...l, touching: false, releasedAt: now };
  }
  return { ...m, local };
}

export function press(m: RemoteModel, id: string, now: number): RemoteModel {
  if (!canSend(m, now)) return m;
  return { ...m, pending: { ...m.pending, press: [...m.pending.press, id] } };
}

export function act(m: RemoteModel, action: RemoteAction, now: number): RemoteModel {
  if (!canSend(m, now)) return m;
  return { ...m, pending: { ...m.pending, actions: [...m.pending.actions, action] } };
}

export const hasPending = (m: RemoteModel): boolean =>
  Object.keys(m.pending.writes).length > 0 ||
  m.pending.press.length > 0 ||
  m.pending.actions.length > 0;

/**
 * Build the next `remoteInput`: all queued writes (latest per id) and presses in order, plus the
 * first queued action (one per message; call again while `hasPending`).
 */
export function takeInput(
  m: RemoteModel,
  now: number,
  unixMs: number,
): [RemoteModel, RemoteInputMessage | null] {
  if (!hasPending(m)) return [m, null];
  if (!m.surface || !canSend(m, now)) return [{ ...m, pending: emptyPending() }, null];
  const seq = m.seq + 1;
  const [action, ...rest] = m.pending.actions;
  const writes = Object.entries(m.pending.writes).map(([id, n]) => ({ id, n }));
  const msg: RemoteInputMessage = {
    kind: 'remoteInput',
    rev: m.surface.rev,
    seq,
    t: unixMs,
    writes,
    press: m.pending.press,
  };
  if (action) msg.action = action;
  const local = { ...m.local };
  for (const w of writes) {
    const l = local[w.id];
    if (l) local[w.id] = { ...l, waitSeq: seq };
  }
  return [{ ...m, seq, local, pending: { writes: {}, press: [], actions: rest } }, msg];
}

/** Drop released local values the Mac never acknowledged (e.g. a write to a held param). */
export function tick(m: RemoteModel, now: number): RemoteModel {
  let changed = false;
  const local: Record<string, LocalValue> = {};
  for (const [id, l] of Object.entries(m.local)) {
    if (!l.touching && l.releasedAt !== null && now - l.releasedAt > LOCAL_EXPIRE_MS) {
      changed = true;
      continue;
    }
    local[id] = l;
  }
  return changed ? { ...m, local } : m;
}

// ---- values and gestures -------------------------------------------------------------------

/** Snap a normalized value to what the param can hold (int steps, enum slots, bool). */
export function snapN(p: RemoteParamInfo | undefined, n: number): number {
  if (!p) return n;
  if (p.type === 'bool' || p.type === 'trigger') return n >= 0.5 ? 1 : 0;
  if (p.type === 'enum') {
    const k = (p.options?.length ?? 1) - 1;
    return k <= 0 ? 0 : Math.round(n * k) / k;
  }
  if (p.type === 'int' && p.min !== undefined && p.max !== undefined && p.max > p.min) {
    const span = p.max - p.min;
    return Math.round(n * span) / span;
  }
  return n;
}

export function formatValue(p: RemoteParamInfo | undefined, n: number): string {
  if (!p) return '';
  if (p.type === 'bool') return n >= 0.5 ? 'on' : 'off';
  if (p.type === 'enum') {
    const o = p.options ?? [];
    return o[Math.round(clamp01(n) * Math.max(0, o.length - 1))] ?? '';
  }
  if (p.type === 'trigger') return '';
  const min = p.min ?? 0;
  const max = p.max ?? 1;
  const v = min + clamp01(n) * (max - min);
  if (p.type === 'int') return String(Math.round(v));
  const span = Math.abs(max - min);
  return v.toFixed(span >= 100 ? 0 : span >= 10 ? 1 : 2);
}

export function rangeText(p: RemoteParamInfo | undefined): string {
  if (!p || p.min === undefined || p.max === undefined) return '';
  return `${p.min} .. ${p.max}`;
}

/**
 * Relative drag: the value moves by the finger's travel, from the value at touch start, so a touch
 * never makes the value jump. One full track length = the whole range.
 */
export function dragValue(startN: number, startPos: number, pos: number, length: number): number {
  if (!(length > 0)) return clamp01(startN);
  return clamp01(startN + (pos - startPos) / length);
}

/** Next enum / bool value for a toggle: bool flips, enum goes to the next option (wraps). */
export function toggleNext(p: RemoteParamInfo | undefined, n: number): number {
  if (!p) return n;
  if (p.type === 'enum') {
    const k = (p.options?.length ?? 1) - 1;
    if (k <= 0) return 0;
    const i = Math.round(clamp01(n) * k);
    return ((i + 1) % (k + 1)) / k;
  }
  return n >= 0.5 ? 0 : 1;
}

/** Is a control usable: the surface said enabled, and every bound param exists. */
export function controlDisabledReason(
  surface: Surface,
  c: { params: string[]; disabled?: string },
): string | null {
  if (c.disabled) return c.disabled;
  for (const id of c.params) if (!surface.params[id]) return `unknown param ${id}`;
  return null;
}

export const ACTIONS = {
  play: { op: 'timeline.play' },
  pause: { op: 'timeline.pause' },
  stop: { op: 'timeline.stop' },
  rewind: { op: 'timeline.rewind' },
} as const satisfies Record<string, RemoteAction>;

export const recallAction = (name: string): RemoteAction => ({ op: 'preset.recall', name });

/**
 * F5-R1 (A4, plan "固定のコントロール"): the Mac's Play / Stop / Restart triggers, always on the
 * screen whether or not the layout has them (Mac: shared/remote/layout.ts `REMOTE_FIXED_PRESS`;
 * it puts them in every surface it can resolve). Sent as presses.
 */
export const FIXED_PRESS = [
  { id: 'play.toggle', label: 'Play' },
  { id: 'play.stop', label: 'Stop' },
  { id: 'scene.restart', label: 'Restart' },
] as const;

/** The fixed triggers the Mac sent with this surface (none before a surface / from an old Mac). */
export function fixedPresses(surface: Surface | null): (typeof FIXED_PRESS)[number][] {
  return surface ? FIXED_PRESS.filter((p) => surface.params[p.id] !== undefined) : [];
}
