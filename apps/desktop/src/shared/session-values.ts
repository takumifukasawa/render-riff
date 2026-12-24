/**
 * P403 (decision 0015 addendum Q83, Q85): the live param values of the running app session.
 *
 * P402 made every start begin from the scene's authored values: live values (moved by MIDI / the
 * palette / Orbit params) are not in last-good. A show still has to survive an output-window-only
 * reload (a crash reloaded by main, Cmd+R), so the output page hands its live values to the MAIN
 * process, which keeps them in memory. Main memory dies with the app, so a fresh process (also
 * the start after the whole app crashed) has an empty store and starts from the authored values:
 * no session id is needed (the alternative, last-good + a session id generated at app start,
 * would add a file field and a stale-id rule for the same effect).
 *
 * Pure (no electron, no fs): `main/session-values-ipc.ts` holds one store, the output page
 * (`host/engine-service.ts`) sends through `createSessionSender`.
 */
import { LAST_GOOD_SETTING_PARAM_IDS, type LastGoodParam } from './last-good';

/** Minimum gap between two sends (<= 4 Hz): a param drag does not flood IPC. */
export const SESSION_SEND_MIN_MS = 250;
/** 16 post passes alone have up to 272 (15 floats + `enabled` + `mix` each), then the effects' params. */
const MAX_ENTRIES = 2048;
const MAX_ID_LEN = 128;

export type SessionValues = Record<string, LastGoodParam>;

function isValue(v: unknown): v is LastGoodParam {
  if (typeof v === 'number') return Number.isFinite(v);
  if (typeof v === 'boolean') return true;
  if (typeof v === 'string') return v.length < 256;
  return (
    Array.isArray(v) &&
    v.length <= 16 &&
    v.every((x) => typeof x === 'number' && Number.isFinite(x))
  );
}

/** RV02: ids that would reach an object's prototype machinery are never values. */
const FORBIDDEN_IDS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * The live entries of `raw`: settings (kept in last-good) and bad entries dropped. RV02: a
 * null-prototype object (a `__proto__` key in a payload cannot rewrite the prototype; those ids
 * are dropped anyway), and only the first MAX_ENTRIES own keys are looked at (no copy of a huge
 * payload's entries first).
 */
export function cleanSessionValues(raw: unknown): SessionValues {
  const out = Object.create(null) as SessionValues;
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return out;
  let seen = 0;
  for (const id in raw) {
    if (!Object.prototype.hasOwnProperty.call(raw, id)) continue;
    if (++seen > MAX_ENTRIES) break;
    const v = (raw as Record<string, unknown>)[id];
    if (
      id.length > MAX_ID_LEN ||
      FORBIDDEN_IDS.has(id) ||
      LAST_GOOD_SETTING_PARAM_IDS.has(id) ||
      !isValue(v)
    )
      continue;
    out[id] = Array.isArray(v) ? [...v] : v;
  }
  return out;
}

/** The live entries of a param map (everything that is not a setting). */
export function liveParams(params: Readonly<Record<string, LastGoodParam>>): SessionValues {
  return cleanSessionValues(params);
}

/** Main's store: lives as long as the app process. */
export type SessionValuesStore = { values: SessionValues };

export function createSessionValuesStore(): SessionValuesStore {
  return { values: {} };
}

/** Replace the stored values with the validated `raw` (what the output page last sent). */
export function saveSessionValues(store: SessionValuesStore, raw: unknown): void {
  store.values = cleanSessionValues(raw);
}

export function loadSessionValues(store: SessionValuesStore): SessionValues {
  return cleanSessionValues(store.values);
}

export type SessionSender = {
  /** Offer the current values: sent now when changed and the gap allows, else on a later call. */
  offer(values: SessionValues): void;
  /** Send the pending values now (before a planned reload). */
  flush(): void;
  /**
   * C403 Restart: the store is emptied at once (an empty set, ignoring the gap) and any pending
   * set is dropped; the next offer sends whatever differs from empty.
   */
  clear(): void;
};

/**
 * Coalesces sends to at most one per `minMs`, change-only, trailing: the latest offered values
 * go out on the first `offer` after the gap (the engine service offers every HUD tick, so a
 * trailing value is never stuck), and `flush` ignores the gap. RV02: when `send` returns a
 * promise that rejects (main did not store them), those values count as not sent: the next
 * offer sends again, even unchanged.
 */
export function createSessionSender(
  send: (values: SessionValues) => void | Promise<unknown>,
  now: () => number,
  minMs: number = SESSION_SEND_MIN_MS,
): SessionSender {
  /** What main holds (JSON); null = unknown (a send failed): the next offer sends whatever it is. */
  let sent: string | null = '{}';
  let pending: SessionValues | null = null;
  let lastAt = -Infinity;
  const post = (values: SessionValues, key: string): void => {
    const r = send(values);
    if (r && typeof (r as Promise<unknown>).then === 'function')
      (r as Promise<unknown>).then(undefined, () => {
        if (sent === key) sent = null; // (a later send since then is what counts)
      });
  };
  const go = (values: SessionValues): void => {
    const key = JSON.stringify(values);
    pending = null;
    if (key === sent) return;
    sent = key;
    lastAt = now();
    post(values, key);
  };
  return {
    offer(values) {
      pending = values;
      if (now() - lastAt >= minMs) go(values);
    },
    flush() {
      if (pending) go(pending);
    },
    clear() {
      pending = null;
      sent = '{}';
      lastAt = now();
      post({}, '{}');
    },
  };
}
