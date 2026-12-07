/**
 * SA03 (decision 0022 B / E): the output window's script runner. Scripts run in the output window
 * (same JS realm as the engine), in Play only: a host client that runs before the stage-3 view
 * (which draws the scene the scripts drive) feeds every `HostFrame` to the runner with the scene
 * mirror. The engine service flips Play / Stop (`play.set`) and Restart; an exception is logged
 * on this page and sent to the editor as `script.error` (its Console shows it).
 *
 * SA04 (decision 0022 C): the scripts write an output-local override patch; `view(mirror)` is the
 * mirror as it renders (the effective scene, `effective(authored, patch)`, with its own revision,
 * bumped when the mirror or the patch changes), handed to the stage-3 views instead of the mirror,
 * so meshes / lights / SDF objects / cameras follow script writes every frame without any op
 * crossing the port. The overridden fields go to the editor as `script.overrides` when the set
 * changes ("Driven by script", the locked gizmo tools). Stop / Restart drop the patch.
 *
 * SA04b (decision 0023): the editor shows script-driven values read-only with their EFFECTIVE
 * values. The Scene view gets the patch with each tab frame (`patch()`, stage3-view's
 * `sceneOverrides`: in step with the picture); the inspector gets `script.values` (the patch, a
 * copy) when it changed, at most every `SCRIPT_VALUES_INTERVAL_MS` (a readout, not a stream of
 * scene ops), and an empty one at once on Stop / Restart.
 */
import {
  createScriptRunner,
  effectiveScriptRunner,
  execScriptRunner,
  overrideFields,
  restartScriptRunner,
  setPlayingScriptRunner,
  statusScriptRunner,
  type ModuleRegistry,
  type OverridePatch,
  type Scene,
  type ScriptErrorReport,
  type ScriptRunnerStatus,
} from '@render-riff/scene';
import type { ScriptErrorEvent, ScriptOverridesEvent, ScriptValuesEvent } from './protocol';
import type { HostClient } from './render-host';

/** SA04b: `script.values` goes out at most this often (ms) while the values change. */
export const SCRIPT_VALUES_INTERVAL_MS = 100;

/** Before the stage-3 view (order 0), after the engine service's own client (-100). */
export const SCRIPT_CLIENT_ORDER = -50;

export type ScriptOutputDeps = {
  /** Default: the app-wide module registry. */
  registry?: ModuleRegistry;
  addClient: (c: HostClient) => () => void;
  /** The scene the output renders (null = none yet). */
  scene: () => Scene | null;
  resolveParam: (id: string) => number | undefined;
  /**
   * SA06: the world matrix of an entity posed outside the scene (the iPhone Camera's capture
   * pose; null = the scene's own pose): `ctx.worldMatrix` returns it (a Follow of the iPhone
   * Camera follows the capture pose).
   */
  externalWorld?: (id: string) => ArrayLike<number> | null;
  emit: (e: ScriptErrorEvent) => void;
  /** SA04: the overridden fields changed (or `resendOverrides`). */
  emitOverrides?: (e: ScriptOverridesEvent) => void;
  /** SA04b: the effective values of the overridden fields (throttled; or `resendOverrides`). */
  emitValues?: (e: ScriptValuesEvent) => void;
  /** Wall clock for the `script.values` throttle (ms; default performance.now). */
  now?: () => number;
  logError?: (message: string) => void;
};

/** What `view` needs of the scene mirror (the rest is passed through). */
export type ScriptViewSource = { scene: Scene; revision: number };

export type ScriptOutput = {
  setPlaying(playing: boolean): void;
  restart(): void;
  status(): ScriptRunnerStatus;
  /** SA04: `m` with its authored scene replaced by the effective one (same object while unchanged). */
  view<M extends ScriptViewSource>(m: M): M;
  /** SA04: the overridden fields per entity now. */
  fields(): ScriptOverridesEvent['entities'];
  /** SA04b: the overridden fields as last sent (the same array while the set is unchanged). */
  drivenFields(): ScriptOverridesEvent['entities'];
  /** SA04b: the override patch now (the runner's own object: copy it before keeping it). */
  patch(): OverridePatch;
  /**
   * SA07: the fields marked "Keep after Stop" (`transform.t`, `actor.data.<key>`; SA05c:
   * `components.<id>.data.<key>`; RV02: a structural prefix with a trailing dot, `transform.`,
   * `components.<id>.`, ... see `isKeptField`): a change of one goes out as `script.values` at
   * once, so the editor's value at Stop is the last frame's; a mark on a written field flushes
   * the values at once. Cleared by Stop / Restart (the editor re-sends them on a new link).
   */
  setKeep(fields: readonly { id: string; field: string }[]): void;
  /** SA04: send the current fields (SA04b: and values) again (a new editor link). */
  resendOverrides(): void;
  dispose(): void;
};

/**
 * SA07 / SA05c: field `field` of entity `id` is marked Keep after Stop (`keep` holds
 * `<entity>\0<field>`): the field itself, or (RV02) a structural prefix holding it, written with a
 * trailing dot (`transform.`, `actor.`, `actor.data.`, `components.`, `components.<id>.`,
 * `components.<id>.data.`; the legacy `components.<id>.data` too). Prefixes are cut only at
 * structural dots: an `actor.data.<key>` key may itself contain dots.
 */
export function isKeptField(keep: ReadonlySet<string>, id: string, field: string): boolean {
  const has = (f: string) => keep.has(`${id}\0${f}`);
  if (has(field)) return true;
  if (field.startsWith('transform.')) return has('transform.');
  if (field.startsWith('actor.data.')) return has('actor.') || has('actor.data.');
  if (!field.startsWith('components.')) return false;
  if (has('components.')) return true;
  const at = field.indexOf('.data.');
  if (at <= 0) return false;
  const component = field.slice(0, at); // components.<id>
  return has(`${component}.`) || has(`${component}.data.`) || has(`${component}.data`);
}

export function scriptErrorEvent(e: ScriptErrorReport): ScriptErrorEvent {
  return e.kind === 'component'
    ? {
        kind: 'component',
        componentType: e.type,
        entity: e.entity,
        entityName: e.entityName,
        component: e.component,
        stage: e.stage,
        message: e.message,
      }
    : { kind: 'system', module: e.module, stage: e.stage, order: e.order, message: e.message };
}

function logLine(e: ScriptErrorReport): string {
  return e.kind === 'component'
    ? `[script] ${e.type} on ${e.entityName} (${e.entity}/${e.component}): ${e.stage} threw: ${e.message}; this component is off until Restart`
    : `[script] ${e.module} system (${e.stage}, ${e.order}) threw: ${e.message}; skipped until Restart`;
}

export function createScriptOutput(d: ScriptOutputDeps): ScriptOutput {
  const logError = d.logError ?? ((m: string) => console.error(m));
  const runner = createScriptRunner({
    ...(d.registry ? { registry: d.registry } : {}),
    resolveParam: d.resolveParam,
    ...(d.externalWorld ? { externalWorld: d.externalWorld } : {}),
    onError: (e) => {
      logError(logLine(e));
      if (e.kind === 'component' && e.error instanceof Error && e.error.stack)
        console.debug(e.error.stack);
      d.emit(scriptErrorEvent(e));
    },
  });
  // the fields last sent (a key of ids + fields: the set, not the values)
  let sentKey = '[]';
  let sent: ScriptOverridesEvent['entities'] = [];
  const sendOverrides = (force: boolean) => {
    const entities = overrideFields(runner.overrides);
    const key = JSON.stringify(entities);
    if (!force && key === sentKey) return;
    sentKey = key;
    sent = entities;
    d.emitOverrides?.({ entities: sent });
  };
  // SA04b: the values last sent (by patch revision; an empty patch goes out at once)
  const now = d.now ?? (() => performance.now());
  let valuesRevision = -1;
  let valuesEmpty = true;
  let valuesAt = -Infinity;
  // SA07: `<entity>\0<field>` of the fields marked Keep after Stop
  const keep = new Set<string>();
  const keepWritten = () =>
    keep.size > 0 &&
    overrideFields(runner.overrides).some((e) => e.fields.some((f) => isKeptField(keep, e.id, f)));
  const sendValues = (force: boolean) => {
    if (!d.emitValues) return;
    const o = runner.overrides;
    const empty = Object.keys(o.patch).length === 0;
    if (!force && (o.revision === valuesRevision || (empty && valuesEmpty))) return;
    const t = now();
    if (!force && !empty && t - valuesAt < SCRIPT_VALUES_INTERVAL_MS && !keepWritten()) return;
    valuesRevision = o.revision;
    valuesEmpty = empty;
    valuesAt = t;
    d.emitValues({ patch: JSON.parse(JSON.stringify(o.patch)) as OverridePatch });
  };
  const sendAll = () => {
    sendOverrides(false);
    sendValues(false);
  };
  const remove = d.addClient({
    order: SCRIPT_CLIENT_ORDER,
    frame: (f) => {
      const scene = d.scene();
      if (scene) execScriptRunner(runner, scene, f);
      sendAll();
    },
  });
  // the view: rebuilt when the mirror (object / scene / revision) or the patch changes
  let cache: {
    from: ScriptViewSource;
    scene: Scene;
    revision: number;
    patch: number;
    out: ScriptViewSource;
  } | null = null;
  let viewRevision = 0;
  const view = <M extends ScriptViewSource>(m: M): M => {
    const patch = runner.overrides.revision;
    if (
      cache &&
      cache.from === m &&
      cache.scene === m.scene &&
      cache.revision === m.revision &&
      cache.patch === patch
    )
      return cache.out as M;
    const out: M = {
      ...m,
      scene: effectiveScriptRunner(runner, m.scene),
      revision: ++viewRevision,
    };
    cache = { from: m, scene: m.scene, revision: m.revision, patch, out };
    return out;
  };
  return {
    setKeep: (fields) => {
      keep.clear();
      for (const f of fields) keep.add(`${f.id}\0${f.field}`);
      // RV02: a Stop right after the mark bakes this frame's value, not one up to 100 ms old
      if (keepWritten()) sendValues(true);
    },
    setPlaying: (p) => {
      keep.clear();
      setPlayingScriptRunner(runner, p);
      sendAll();
    },
    restart: () => {
      keep.clear();
      restartScriptRunner(runner);
      sendAll();
    },
    status: () => statusScriptRunner(runner),
    view,
    fields: () => overrideFields(runner.overrides),
    drivenFields: () => sent,
    patch: () => runner.overrides.patch,
    resendOverrides: () => {
      sendOverrides(true);
      sendValues(true);
    },
    dispose: () => {
      setPlayingScriptRunner(runner, false);
      remove();
    },
  };
}
