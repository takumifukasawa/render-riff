/**
 * R415: refused scene edits are visible. An edit the op applier refuses (`SceneOpError`: the SDF
 * map file cap, a reparent cycle, any validation failure) or one refused because a drag is open
 * (R412 `editorSceneBusy`) puts ONE line in the Console panel (source `scene`) with the reason in
 * plain words; a busy refusal at most once per drag (per open transaction). The last refusal is
 * kept per store, so the inspector can show it next to the field (the SDF map file cap: the entity's
 * SDF Object section). Plain data + functions; nothing persisted.
 */
import { useSyncExternalStore } from 'react';
import {
  appendConsoleLog,
  getConsoleLog,
  type ConsoleEntry,
  type ConsoleLog,
} from '../console/console-log';
import type { EditorScene } from './scene-store';

export type SceneRefusalKind = 'busy' | 'sdf-map-cap' | 'invalid';

export type SceneRefusal = {
  kind: SceneRefusalKind;
  /** The edit's label ("Set SDF map", "Add SDF Object", ...). */
  label: string;
  /** The reason in plain words. */
  reason: string;
  /** The entity the edit was on (null: a structural edit or unknown). */
  entity: string | null;
};

export type SceneRefusals = {
  /** The last refusal that still applies (cleared by the next edit that goes through). */
  last: SceneRefusal | null;
  /** The open transaction a busy refusal was already reported for (once per drag). */
  busyTx: object | null;
  log: ConsoleLog;
  listeners: Set<() => void>;
};

const byStore = new WeakMap<EditorScene, SceneRefusals>();

export function createSceneRefusals(log: ConsoleLog = getConsoleLog()): SceneRefusals {
  return { last: null, busyTx: null, log, listeners: new Set() };
}

/** The refusals of `store` (created on first use, logging to the page's Console). */
export function getSceneRefusals(store: EditorScene): SceneRefusals {
  let r = byStore.get(store);
  if (!r) {
    r = createSceneRefusals();
    byStore.set(store, r);
  }
  return r;
}

/** Tests: route `store`'s refusals to `log`. */
export function setSceneRefusalsLog(store: EditorScene, log: ConsoleLog): SceneRefusals {
  const r = createSceneRefusals(log);
  byStore.set(store, r);
  return r;
}

const SDF_CAP = /too many SDF map files \(limit (\d+)/;
const TOO_MANY = /too many entities \((\d+), limit (\d+)\)/;
const CYCLE = /would make a cycle|parent cycle|cannot be its own parent/;

/** The kind and the plain-words reason of an op applier's refusal message. */
export function explainSceneOpError(message: string): { kind: SceneRefusalKind; reason: string } {
  const cap = SDF_CAP.exec(message);
  if (cap)
    return {
      kind: 'sdf-map-cap',
      reason:
        `the scene already uses ${cap[1]} different SDF map files, the most it can have; ` +
        'reuse one of those files or remove an SDF object that uses another one',
    };
  const many = TOO_MANY.exec(message);
  if (many)
    return {
      kind: 'invalid',
      reason: `the scene already has the most entities it can hold (${many[2]})`,
    };
  if (CYCLE.test(message))
    return {
      kind: 'invalid',
      reason: 'an entity cannot be moved inside itself or its own children',
    };
  return { kind: 'invalid', reason: `the scene would not be valid (${message})` };
}

export const BUSY_REASON = 'a drag is in progress; release the mouse first';

/** The Console line of a refusal. */
export function sceneRefusalEntry(r: SceneRefusal): ConsoleEntry {
  return { level: 'warn', source: 'scene', message: `${r.label} was not applied: ${r.reason}` };
}

function notify(r: SceneRefusals): void {
  for (const l of [...r.listeners]) l();
}

function record(r: SceneRefusals, refusal: SceneRefusal): void {
  r.last = refusal;
  appendConsoleLog(r.log, sceneRefusalEntry(refusal));
  notify(r);
}

/**
 * A busy refusal (R412) while transaction `tx` is open: reported once per `tx`. Returns whether
 * it was reported (false: already reported for this drag).
 */
export function reportBusyRefusal(store: EditorScene, label: string, tx: object): boolean {
  const r = getSceneRefusals(store);
  if (r.busyTx === tx) return false;
  r.busyTx = tx;
  console.warn(`[scene] ${label} ignored: a drag is in progress`);
  record(r, { kind: 'busy', label, reason: BUSY_REASON, entity: null });
  return true;
}

/** An op applier refusal of the edit `label` (on `entity`, when it is about one). */
export function reportOpRefusal(
  store: EditorScene,
  label: string,
  message: string,
  entity: string | null,
): SceneRefusal {
  console.warn(`[scene] ${label} refused: ${message}`);
  const refusal: SceneRefusal = { ...explainSceneOpError(message), label, entity };
  record(getSceneRefusals(store), refusal);
  return refusal;
}

/** DA2: `dir` came to the step `label`, which no longer applies: the history dropped it. */
export function reportDroppedStep(
  store: EditorScene,
  dir: 'Undo' | 'Redo',
  label: string,
  message: string,
): void {
  appendConsoleLog(getSceneRefusals(store).log, {
    level: 'warn',
    source: 'scene',
    message: `${dir} of "${label}" was dropped, it no longer applies: ${explainSceneOpError(message).reason}; ${dir} again for the next step`,
  });
}

/**
 * An edit went through: the last refusal no longer applies when the edit was on its entity, or
 * structural (`entity` null: add / delete / duplicate / move change what the scene holds).
 */
export function clearSceneRefusal(store: EditorScene, entity: string | null): void {
  const r = byStore.get(store);
  if (!r?.last) return;
  if (entity !== null && r.last.entity !== null && r.last.entity !== entity) return;
  r.last = null;
  notify(r);
}

/** The SDF map file cap refusal shown on `entity`'s SDF Object section, or null. */
export function sdfMapRefusalOf(last: SceneRefusal | null, entity: string): SceneRefusal | null {
  return last?.kind === 'sdf-map-cap' && last.entity === entity ? last : null;
}

/** React: `store`'s last refusal (re-renders when it changes). */
export function useSceneRefusal(store: EditorScene): SceneRefusal | null {
  const r = getSceneRefusals(store);
  return useSyncExternalStore(
    (cb) => {
      r.listeners.add(cb);
      return () => void r.listeners.delete(cb);
    },
    () => r.last,
  );
}
