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
 *
 * TL06 (decision 0028 §5): the runner's timeline layer sits on top of the patch in `view` (the
 * timeline evaluation, TL08, applies its output to `timelineStack()`: one layer per director, TL17);
 * `timelineFields()` lists the fields they drive now (the union) for the editor ("Driven by
 * timeline", TL11). Stop / Restart clear them.
 *
 * TBR2 (decision 0031 D16): `effectiveValues()` = the SELECTED entities' timeline-held fields as
 * rendered, stamped `{director: tick}` (./effective-values.ts); they ride on each Scene view frame
 * and on `script.values`. The selection (`setSelectionSource`: the editor's `sceneView.state`) and
 * the stamp (`setStampSource`: the timeline core) are wired after creation. Nothing is computed while
 * nothing is selected or the timeline does not evaluate. `framePatch()` is the scripts' patch as an
 * immutable snapshot (one copy per patch revision, not one per frame).
 */
import {
  createScriptRunner,
  effectiveScriptRunner,
  execScriptRunner,
  overrideFields,
  timelineStackDrivenFields,
  timelineStackRevision,
  holdProjectScriptRunner,
  midiFeed,
  resetMidiFeed,
  resetScriptWarn,
  resetVfxOutput,
  restartScriptRunner,
  seekScriptRunner,
  setPlayingScriptRunner,
  setPreviewScriptRunner,
  setTimelineEvaluatorScriptRunner,
  setTimelineEventsScriptRunner,
  setVfxContext,
  statusScriptRunner,
  takeVfxBursts,
  vfxOutput,
  warnVfxOnce,
  type MidiFeed,
  type VfxOutput,
  type ModuleRegistry,
  type OverridePatch,
  type Scene,
  type ScriptErrorReport,
  type TimelineStack,
  type TimelineEvaluator,
  type TimelineEventSource,
  type ScriptRunnerStatus,
  type ScriptTimeline,
} from '@render-riff/scene';
import type { ScriptLoadPurpose } from '../../../shared/script-safety';
import type {
  FramePatch,
  ScriptErrorEvent,
  ScriptOverridesEvent,
  ScriptValuesEvent,
} from './protocol';
import { selectedHeldPatch, type EffectiveStamp, type EffectiveValues } from './effective-values';
import type { HostClient } from './render-host';
import { componentStageLabel } from '../scripts/script-errors';

/** SA04b: `script.values` goes out at most this often (ms) while the values change. */
export const SCRIPT_VALUES_INTERVAL_MS = 100;

/** Before the stage-3 view (order 0), after the engine service's own client (-100). */
export const SCRIPT_CLIENT_ORDER = -50;

export type ScriptOutputDeps = {
  /** Default: the app-wide module registry. */
  registry?: ModuleRegistry;
  /** SC02: the `render-riff/midi` feed, reset on Play / Restart (default: the app-wide one). */
  midi?: MidiFeed;
  /**
   * SC04b: the `render-riff/vfx` output (default: the app-wide one): it reaches the runner while
   * playing, its requests are handed to `burst` after each scripts' frame, reset on Play / Restart.
   */
  vfx?: VfxOutput;
  /** SC04b: n particles on the output's VFX lane `lane` this frame; false = no such lane runs. */
  burst?: (lane: string, n: number) => boolean;
  /** RC01 (C2): drop the bursts handed to the lanes that no step consumed yet (Restart / Stop). */
  clearBursts?: () => void;
  /**
   * RC01 (CC2): the output's lanes have a live capture to spawn from (a burst spawns nothing
   * without one: it is accepted by `burst`, then warned about once per run). Absent = not checked.
   */
  captureLive?: () => boolean;
  addClient: (c: HostClient) => () => void;
  /** The scene the output renders (null = none yet). */
  scene: () => Scene | null;
  resolveParam: (id: string) => number | undefined;
  emit: (e: ScriptErrorEvent) => void;
  /** SA04: the overridden fields changed (or `resendOverrides`). */
  emitOverrides?: (e: ScriptOverridesEvent) => void;
  /** SA04b: the effective values of the overridden fields (throttled; or `resendOverrides`). */
  emitValues?: (e: ScriptValuesEvent) => void;
  /** Wall clock for the `script.values` throttle (ms; default performance.now). */
  now?: () => number;
  logError?: (message: string) => void;
  /**
   * SB02: load the project's scripts (a new generation, into the registry). Play and Restart
   * call it and the runner runs no frame until it settles (what runs is what was saved then).
   * SB05: `purpose` `play` = a press (Restart, or Play with a restart), `resume` = the output
   * re-entered Play without one (a re-link): main's gate restarts stopped scripts on `play` only.
   */
  reload?: (purpose: ScriptLoadPurpose) => Promise<void>;
  /**
   * SB05: Panic Safe is on (`panic.mode` bypass). Checked every frame: turning it on stops the
   * project's scripts (SB05b: only the non built-in modules' instances and systems: torn down,
   * their override fields dropped, no frame runs for them; the built-in Orbit / Follow keep
   * running) until the next Play / Restart made while it is off.
   */
  safe?: () => boolean;
  /** SB02: where a thrown value came from in a project script (source line / col), or null. */
  locate?: (
    error: unknown,
  ) => { file: string; line: number | null; col: number | null; stack: string } | null;
};

/** What `view` needs of the scene mirror (the rest is passed through). */
export type ScriptViewSource = { scene: Scene; revision: number };

export type ScriptOutput = {
  /** SB05: `press` = the user's Play / Restart (default true); false = a re-link's resend. */
  setPlaying(playing: boolean, press?: boolean): void;
  restart(): void;
  /** SB05: Panic Safe stopped the project's scripts (until the next Play / Restart). */
  held(): boolean;
  /** SB05: the runner runs the project's scripts now (playing, not stopped by Panic Safe). */
  running(): boolean;
  /** SB02: a Play / Restart load is pending (the runner waits for it). RB02: Stop clears it. */
  loading(): boolean;
  status(): ScriptRunnerStatus;
  /** SA04: `m` with its authored scene replaced by the effective one (same object while unchanged). */
  view<M extends ScriptViewSource>(m: M): M;
  /** SA04: the overridden fields per entity now. */
  fields(): ScriptOverridesEvent['entities'];
  /** SA04b: the overridden fields as last sent (the same array while the set is unchanged). */
  drivenFields(): ScriptOverridesEvent['entities'];
  /** TL11: the timeline's held fields as last sent (a stable reference while unchanged). */
  timelineDrivenFields(): ScriptOverridesEvent['entities'];
  /** SA04b: the override patch now (the runner's own object: copy it before keeping it). */
  patch(): OverridePatch;
  /**
   * TBR2: the override patch as a snapshot never mutated afterwards (a new copy only when the
   * patch changed; the same object on still frames), or null when empty. A Scene view frame
   * carries it as it is.
   */
  framePatch(): FramePatch | null;
  /**
   * TBR2 (0031 D16): the selected entities' held fields as rendered + the `{director: tick}`
   * stamp, a snapshot (the same object while nothing changed); null when nothing is selected or
   * the timeline does not evaluate now.
   */
  effectiveValues(): EffectiveValues | null;
  /** TBR2: where the selection comes from (the editor's Scene view state; default none). */
  setSelectionSource(selected: (() => readonly string[] | null) | null): void;
  /**
   * TBR2: the stamp of what the timeline layers show now (`timelineCoreStamp`): returns `prev`
   * when unchanged, null when the timeline does not evaluate. Absent: no effective values.
   */
  setStampSource(
    stamp: ((prev: EffectiveStamp | null, primary: string | null) => EffectiveStamp | null) | null,
  ): void;
  /**
   * TL06 / TL17: the timeline layers (0028 §5) on top of the patch, one per director in scene
   * order: the timeline evaluation (TL08) sets them (`setTimelineStackLayers`), binds and applies
   * its output to each (`bindTimelineLayer` / `applyTimelineOutput` / `clearTimelineLayer`);
   * Stop / Restart clear them.
   */
  timelineStack(): TimelineStack;
  /** TL06: the fields the timeline drives now (entity id + field; activations expanded; every layer). */
  timelineFields(): { id: string; fields: string[] }[];
  /** TL08: the timeline evaluation of every runner frame (null: none; the host clock). */
  setTimelineEvaluator(evaluate: TimelineEvaluator | null): void;
  /**
   * CA3 (0037 §6.1): the markers the timeline evaluation passed this frame (null: none); the
   * runner calls their `events` handlers in Play after `onSeek`, before `onTimeline`.
   */
  setTimelineEvents(source: TimelineEventSource | null): void;
  /** TL08: the main director jumped between frames: `onSeek` once (Play / Edit Preview). */
  seekTimeline(clock: ScriptTimeline): void;
  /**
   * TL08 (0028 §9): Edit Preview. In Edit the runner then runs the timeline evaluation and the
   * `previewInEdit` instances' onTimeline; off tears them down (authored values back).
   */
  setPreview(on: boolean): void;
  /**
   * SA07: the fields marked "Keep after Stop" (`transform.t`, V604 the role data too:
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
 * trailing dot (`transform.`, `components.`, `components.<id>.`,
 * `components.<id>.data.`). SB07: any object holding it, with or without the trailing dot
 * (`components.<id>.data.bloom` holds `components.<id>.data.bloom.intensity`; the legacy `components.<id>.data`
 * too). Prefixes are cut at the field's dots (data keys contain none).
 */
export function isKeptField(keep: ReadonlySet<string>, id: string, field: string): boolean {
  const has = (f: string) => keep.has(`${id}\0${f}`);
  if (has(field)) return true;
  const parts = field.split('.');
  for (let n = 1; n < parts.length; n++) {
    const prefix = parts.slice(0, n).join('.');
    if (has(`${prefix}.`) || (n >= 2 && has(prefix))) return true;
  }
  return false;
}

/** No entity in the patch (no allocation, unlike `Object.keys`). */
function isEmptyPatch(p: OverridePatch): boolean {
  for (const k in p) if (Object.prototype.hasOwnProperty.call(p, k)) return false;
  return true;
}

/** SB02: the place of a project script's exception (`file` / `line` / `col`, when known). */
type ErrorPlace = { file: string; line: number | null; col: number | null } | null;

function placeFields(at: ErrorPlace): Pick<ScriptErrorEvent, 'file' | 'line' | 'col'> {
  if (!at) return {};
  return {
    file: at.file,
    ...(at.line !== null ? { line: at.line } : {}),
    ...(at.col !== null ? { col: at.col } : {}),
  };
}

export function scriptErrorEvent(e: ScriptErrorReport, at: ErrorPlace = null): ScriptErrorEvent {
  return e.kind === 'component'
    ? {
        kind: 'component',
        componentType: e.type,
        entity: e.entity,
        entityName: e.entityName,
        component: e.component,
        stage: e.stage,
        ...(e.event !== undefined ? { event: e.event } : {}),
        message: e.message,
        ...placeFields(at),
      }
    : {
        kind: 'system',
        module: e.module,
        stage: e.stage,
        order: e.order,
        message: e.message,
        ...placeFields(at),
      };
}

function logLine(e: ScriptErrorReport, at: ErrorPlace): string {
  const where = at ? ` at ${at.file}:${at.line ?? '?'}:${at.col ?? '?'}` : '';
  return e.kind === 'component'
    ? `[script] ${e.type} on ${e.entityName} (${e.entity}/${e.component}): ${componentStageLabel(e)} threw: ${e.message}${where}; this component is off until Restart`
    : `[script] ${e.module} system (${e.stage}, ${e.order}) threw: ${e.message}${where}; skipped until Restart`;
}

export function createScriptOutput(d: ScriptOutputDeps): ScriptOutput {
  const logError = d.logError ?? ((m: string) => console.error(m));
  const runner = createScriptRunner({
    ...(d.registry ? { registry: d.registry } : {}),
    resolveParam: d.resolveParam,
    onError: (e) => {
      const at = d.locate?.(e.error) ?? null;
      logError(logLine(e, at));
      // SB02: the stack with project-script frames as scripts/a.ts:L:C (source columns)
      const stack = at?.stack ?? (e.error instanceof Error ? e.error.stack : undefined);
      if (stack) console.debug(stack);
      d.emit(scriptErrorEvent(e, at));
    },
  });
  // SC04b: `burst` reaches the runner only while it plays on this output
  const vfx = d.vfx ?? vfxOutput;
  setVfxContext(vfx, () => (runner.playing ? runner.lastCtx : null));
  const flushBursts = () => {
    const requests = takeVfxBursts(vfx);
    // RC01 (C1): requests made while not playing (a Stop's onDestroy) belong to no run
    if (!runner.playing) return;
    for (const [lane, n] of requests) {
      if (!(d.burst?.(lane, n) ?? false))
        warnVfxOnce(
          vfx,
          `output-lane:${lane}`,
          `burst: no VFX lane "${lane}" runs in the output (3D view closed or unknown lane); ignored`,
        );
      else if (d.captureLive && !d.captureLive())
        warnVfxOnce(
          vfx,
          'no-capture',
          'burst: no live capture (phone / clip) to spawn from, so nothing appears; dropped',
        );
    }
  };
  // a new run (Play / Restart): the MIDI notes, the burst requests and the warnings of the old one end
  const resetRun = () => {
    resetMidiFeed(d.midi ?? midiFeed); // SC02: notes from before Play belong to no frame
    resetVfxOutput(vfx);
    d.clearBursts?.();
    resetScriptWarn();
  };
  // SB02: the runner waits for a Play / Restart load (the token of the newest one)
  let gated = false;
  let loadToken = 0;
  let scheduled = false;
  let purpose: ScriptLoadPurpose = 'resume';
  const requestReload = (why: ScriptLoadPurpose) => {
    const reload = d.reload;
    if (!reload) return;
    if (why === 'play') purpose = 'play';
    if (scheduled) return;
    scheduled = true;
    gated = true;
    // a microtask: Play's setPlaying + restart in one `play.set` ask once (the stronger purpose)
    queueMicrotask(() => {
      scheduled = false;
      const token = ++loadToken;
      const p = purpose;
      purpose = 'resume';
      void reload(p)
        .catch(() => {})
        .finally(() => {
          if (token !== loadToken) return;
          gated = false;
          // RC01 (C3): notes that came during the load belong to no frame; the first frame's CC
          // values are the ones at the gate's opening
          resetMidiFeed(d.midi ?? midiFeed);
        });
    });
  };
  // the fields last sent (a key of ids + fields: the set, not the values)
  let sentKey = '[[],[]]';
  let sent: ScriptOverridesEvent['entities'] = [];
  // TL11: the timeline layer's held fields (same change-only rule; the reference stays while unchanged)
  let sentTimeline: ScriptOverridesEvent['entities'] = [];
  const sendOverrides = (force: boolean) => {
    const entities = overrideFields(runner.overrides);
    const timeline = timelineStackDrivenFields(runner.timelineStack, d.scene());
    const key = JSON.stringify([entities, timeline]);
    if (!force && key === sentKey) return;
    sentKey = key;
    sent = entities;
    sentTimeline = timeline;
    d.emitOverrides?.({ entities: sent, ...(timeline.length > 0 ? { timeline } : {}) });
  };
  // TBR2: the patch snapshot (one copy per revision)
  let snapRevision = -1;
  let snap: FramePatch | null = null;
  const framePatch = (): FramePatch | null => {
    const o = runner.overrides;
    if (o.revision === snapRevision) return snap;
    snapRevision = o.revision;
    snap = isEmptyPatch(o.patch)
      ? null
      : (JSON.parse(JSON.stringify(o.patch)) as unknown as FramePatch);
    return snap;
  };
  // TBR2 (0031 D16): the selection's effective values (computed only while something is selected)
  let selectionSource: (() => readonly string[] | null) | null = null;
  let stampSource:
    ((prev: EffectiveStamp | null, primary: string | null) => EffectiveStamp | null) | null = null;
  let stamp: EffectiveStamp | null = null;
  let eff: {
    primary: string | null;
    scene: Scene | null;
    patch: number;
    timeline: number;
    stamp: EffectiveStamp;
    out: EffectiveValues;
  } | null = null;
  const effectiveValues = (): EffectiveValues | null => {
    const selected = selectionSource?.();
    if (!selected || selected.length === 0 || !stampSource) return null;
    stamp = stampSource(stamp, selected[0] ?? null);
    if (!stamp) return null;
    const scene = d.scene();
    const patch = runner.overrides.revision;
    const timeline = timelineStackRevision(runner.timelineStack);
    if (
      eff &&
      eff.primary === (selected[0] ?? null) &&
      eff.scene === scene &&
      eff.patch === patch &&
      eff.timeline === timeline &&
      eff.stamp === stamp
    )
      return eff.out;
    const held =
      selectedHeldPatch(scene, runner.overrides.patch, runner.timelineStack, selected) ?? {};
    eff = { primary: selected[0] ?? null, scene, patch, timeline, stamp, out: { held, stamp } };
    return eff.out;
  };
  // SA04b: the values last sent (by patch revision; an empty patch goes out at once)
  const now = d.now ?? (() => performance.now());
  let valuesRevision = -1;
  let valuesEffective: EffectiveValues | null = null;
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
    const effective = effectiveValues();
    if (!force && o.revision === valuesRevision && effective === valuesEffective) return;
    const empty = isEmptyPatch(o.patch) && effective === null;
    if (!force && empty && valuesEmpty) return;
    const t = now();
    if (!force && !empty && t - valuesAt < SCRIPT_VALUES_INTERVAL_MS && !keepWritten()) return;
    valuesRevision = o.revision;
    valuesEffective = effective;
    valuesEmpty = empty;
    valuesAt = t;
    d.emitValues({
      // read-only by contract: the event is posted (structured clone) and never mutated here
      patch: (framePatch() ?? {}) as OverridePatch,
      ...(effective ? { effective } : {}),
    });
  };
  const sendAll = () => {
    sendOverrides(false);
    sendValues(false);
  };
  // SB05: Panic Safe stopped the project's scripts (cleared by a Play / Restart made while Safe
  // is off). SB05b: the runner tears the project instances down on its next frame (their fields
  // leave the patch, like Stop); the built-in components and systems are untouched.
  let held = false;
  const hold = () => {
    held = true;
    holdProjectScriptRunner(runner, true);
    if (runner.playing)
      logError(
        '[scripts] Panic Safe: the project scripts are stopped. Play or Restart (with Safe off) runs them again.',
      );
  };
  const release = () => {
    held = false;
    holdProjectScriptRunner(runner, false);
  };
  const remove = d.addClient({
    order: SCRIPT_CLIENT_ORDER,
    frame: (f) => {
      if (!held && d.safe?.()) hold();
      const scene = d.scene();
      if (scene && !gated) execScriptRunner(runner, scene, f);
      flushBursts();
      sendAll();
    },
  });
  // the view: rebuilt when the mirror (object / scene / revision) or the patch changes
  let cache: {
    from: ScriptViewSource;
    scene: Scene;
    revision: number;
    patch: number;
    timeline: number;
    out: ScriptViewSource;
  } | null = null;
  let viewRevision = 0;
  const view = <M extends ScriptViewSource>(m: M): M => {
    const patch = runner.overrides.revision;
    const timeline = timelineStackRevision(runner.timelineStack);
    if (
      cache &&
      cache.from === m &&
      cache.scene === m.scene &&
      cache.revision === m.revision &&
      cache.patch === patch &&
      cache.timeline === timeline
    )
      return cache.out as M;
    const out: M = {
      ...m,
      scene: effectiveScriptRunner(runner, m.scene),
      revision: ++viewRevision,
    };
    cache = { from: m, scene: m.scene, revision: m.revision, patch, timeline, out };
    return out;
  };
  return {
    setKeep: (fields) => {
      keep.clear();
      for (const f of fields) keep.add(`${f.id}\0${f.field}`);
      // RV02: a Stop right after the mark bakes this frame's value, not one up to 100 ms old
      if (keepWritten()) sendValues(true);
    },
    setPlaying: (p, press = true) => {
      keep.clear();
      if (p && !runner.playing) {
        resetRun();
        if (press) release();
        requestReload(press ? 'play' : 'resume'); // SB02: Play runs what is saved now
      }
      if (!p && gated) {
        // RB02: Stop does not wait for a pending load (it may never settle before it times out):
        // the gate opens, and that load no longer opens it (the next Play waits for its own)
        gated = false;
        loadToken++;
      }
      setPlayingScriptRunner(runner, p);
      // RC01 (C1): the teardown's hooks (onDestroy) may have burst: those requests end with the run
      if (!p) {
        resetVfxOutput(vfx);
        d.clearBursts?.();
      }
      sendAll();
    },
    restart: () => {
      keep.clear();
      if (runner.playing) {
        release();
        requestReload('play'); // SB02: Restart applies the saved scripts
      }
      restartScriptRunner(runner);
      resetRun(); // RC01 (C1): after the teardown, whose onDestroy bursts belong to the old run
      sendAll();
    },
    held: () => held,
    running: () => runner.playing && !held,
    loading: () => gated,
    status: () => statusScriptRunner(runner),
    view,
    fields: () => overrideFields(runner.overrides),
    drivenFields: () => sent,
    timelineDrivenFields: () => sentTimeline,
    patch: () => runner.overrides.patch,
    framePatch,
    effectiveValues,
    setSelectionSource: (selected) => {
      selectionSource = selected;
    },
    setStampSource: (s) => {
      stampSource = s;
      stamp = null;
    },
    timelineStack: () => runner.timelineStack,
    timelineFields: () => timelineStackDrivenFields(runner.timelineStack, d.scene()),
    setTimelineEvaluator: (evaluate) => setTimelineEvaluatorScriptRunner(runner, evaluate),
    setTimelineEvents: (source) => setTimelineEventsScriptRunner(runner, source),
    seekTimeline: (clock) => seekScriptRunner(runner, clock),
    setPreview: (on) => {
      setPreviewScriptRunner(runner, on);
      sendAll();
    },
    resendOverrides: () => {
      sendOverrides(true);
      sendValues(true);
    },
    dispose: () => {
      setPlayingScriptRunner(runner, false);
      setVfxContext(vfx, null);
      remove();
    },
  };
}
