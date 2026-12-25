/**
 * What feeds the console (U04): compile results / errors, the iPhone capture link, MIDI devices,
 * the last-good restore, panics, GPU failure notices and output placement changes. The entry
 * functions are pure (state before -> state now -> line or null: only changes are logged, not the
 * 4 Hz HUD ticks); `startConsoleFeeds` subscribes them to the page's sources.
 */
import type { CaptureStatus } from '../../../shared/capture';
import type { PlacementState } from '../../../shared/output-placement';
import { PANIC_DESCRIPTIONS, PANIC_NAMES } from '../../../shared/panic-keys';
import type { EditorDiagnostic } from '../editor/diagnostics';
import { errorStripSummary } from '../editor/error-strip-model';
import type {
  EngineHud,
  EventOf,
  MidiStateEvent,
  ScriptErrorEvent,
  ScriptWarnEvent,
  ScriptsStateEvent,
} from '../host/protocol';
import type { PanicMode } from '../host/panic';
import type { FunctionApplied } from '../host/protocol';
import { outputDescription } from '../header/header-model';
import { watchPlacement } from '../header/use-placement';
import { failureStatus } from '../ui/FailureControl';
import { appendConsoleLog, type ConsoleEntry, type ConsoleLog } from './console-log';

export function diagnosticsEntry(
  label: string,
  list: readonly EditorDiagnostic[],
  prevCount: number,
  text: string | null,
): ConsoleEntry | null {
  const s = errorStripSummary(list, text);
  if (s) {
    const more = s.more > 0 ? ` (+${s.more} more)` : '';
    return {
      level: 'error',
      source: 'compile',
      message: `${label}: ${s.location} ${s.message}${more}`,
    };
  }
  if (prevCount > 0)
    return {
      level: 'info',
      source: 'compile',
      message: `${label}: compiles again, errors cleared`,
    };
  return null;
}

/** An apply reply the editor got. Failures are logged from their diagnostics (diagnosticsEntry). */
export function applyEntry(label: string, status: FunctionApplied['status']): ConsoleEntry | null {
  if (status === 'applied')
    return { level: 'info', source: 'compile', message: `${label}: compiled and applied` };
  if (status === 'queued')
    return {
      level: 'info',
      source: 'compile',
      message: `${label}: not running, applied when it starts`,
    };
  return null;
}

const linkName = (l: CaptureStatus['link']) =>
  l === 'usb' ? 'USB' : l === 'wifi' ? 'Wi-Fi' : 'link';
const captureKey = (s: CaptureStatus | null) =>
  s ? `${s.state}|${s.link ?? ''}|${s.lastError ?? ''}` : 'idle||';

export function captureEntry(prev: CaptureStatus | null, next: CaptureStatus): ConsoleEntry | null {
  if (captureKey(prev) === captureKey(next)) return null;
  if (!prev && next.state === 'idle' && !next.lastError) return null; // nothing happened yet
  const err = next.lastError ? `: ${next.lastError}` : '';
  const level: ConsoleEntry['level'] = next.lastError
    ? 'error'
    : next.state === 'connecting' || next.state === 'reconnecting'
      ? 'warn'
      : 'info';
  const msg =
    next.state === 'connected'
      ? `iPhone connected (${linkName(next.link)})`
      : next.state === 'idle'
        ? 'iPhone disconnected'
        : `iPhone ${next.state}${next.link ? ` (${linkName(next.link)})` : ''}`;
  return { level, source: 'capture', message: `${msg}${err}` };
}

export function midiEntries(prev: MidiStateEvent | null, next: MidiStateEvent): ConsoleEntry[] {
  const out: ConsoleEntry[] = [];
  if (next.status === 'unavailable' && prev?.status !== 'unavailable')
    out.push({
      level: 'warn',
      source: 'midi',
      message: 'MIDI unavailable (Web MIDI refused or missing)',
    });
  const key = (d: { id: string; name: string }) => `${d.id}\u0000${d.name}`;
  const before = new Map((prev?.devices ?? []).map((d) => [key(d), d.name]));
  const now = new Map(next.devices.map((d) => [key(d), d.name]));
  for (const [id, name] of now)
    if (!before.has(id))
      out.push({ level: 'info', source: 'midi', message: `MIDI device connected: ${name}` });
  for (const [id, name] of before)
    if (!now.has(id))
      out.push({ level: 'warn', source: 'midi', message: `MIDI device disconnected: ${name}` });
  return out;
}

export function lastGoodEntry(
  prev: EngineHud['lastGood'] | null,
  next: EngineHud['lastGood'],
): ConsoleEntry | null {
  if (prev?.state === next.state) return null;
  switch (next.state) {
    case 'restoring':
      return { level: 'info', source: 'last-good', message: 'restoring the last good code' };
    case 'restored':
      return { level: 'info', source: 'last-good', message: 'last good code restored' };
    case 'skipped':
      return {
        level: 'warn',
        source: 'last-good',
        message: `last good not restored (the previous start crashed restoring it): ${next.skipped.join(', ')}; apply again`,
      };
    default:
      return null;
  }
}

export function placementEntry(
  prev: PlacementState | null,
  next: PlacementState,
): ConsoleEntry | null {
  const text = (s: PlacementState) =>
    `${outputDescription(s)}${s.settings.alwaysOnTop ? ', always on top' : ''}`;
  if (prev && text(prev) === text(next)) return null;
  return { level: 'info', source: 'output', message: `output: ${text(next)}` };
}

export function panicEntry(prev: PanicMode, next: PanicMode): ConsoleEntry | null {
  if (prev === next) return null;
  if (next === 'bypass')
    return {
      level: 'warn',
      source: 'panic',
      message: `${PANIC_NAMES.bypass} on: ${PANIC_DESCRIPTIONS.bypass}`,
    };
  if (next === 'blackout')
    return {
      level: 'warn',
      source: 'panic',
      message: `${PANIC_NAMES.blackout} on: ${PANIC_DESCRIPTIONS.blackout}`,
    };
  return { level: 'info', source: 'panic', message: 'panic off: output restored' };
}

/** R416: at most one "particles re-seeded" line per this many ms. */
export const RESEED_CONSOLE_MS = 10_000;

/** R416: what the re-seed feed saw last (free-particle hits, per-lane counters, last line). */
export type ReseedWatch = { free: number; lanes: Map<string, number>; loggedAt: number };

export function createReseedWatch(): ReseedWatch {
  return { free: 0, lanes: new Map(), loggedAt: Number.NEGATIVE_INFINITY };
}

/**
 * R416: a warn line when particles were re-seeded since the last tick (the free particles'
 * readback hits, a VFX lane's `reseeded` counter grew), rate-limited to one per
 * RESEED_CONSOLE_MS. Re-seeds inside the window are folded into the next line's names only if
 * they recur after it. A counter that went down (the output page was reloaded, the lane was
 * recreated) is a new baseline.
 */
export function reseedEntry(
  w: ReseedWatch,
  free: number,
  lanes: readonly { id: string; reseeded: number | null }[],
  now: number,
): ConsoleEntry | null {
  const grew: string[] = [];
  if (free > w.free) grew.push('free particles');
  w.free = free;
  for (const l of lanes) {
    if (l.reseeded === null) continue;
    if (l.reseeded > (w.lanes.get(l.id) ?? 0)) grew.push(l.id);
    w.lanes.set(l.id, l.reseeded);
  }
  if (grew.length === 0 || now - w.loggedAt < RESEED_CONSOLE_MS) return null;
  w.loggedAt = now;
  return {
    level: 'warn',
    source: 'particles',
    message: `particles re-seeded (non-finite): ${grew.join(', ')} — a particle went Inf / NaN or beyond 1,048,576 m (the acceleration / update diverges); particles.reset re-seeds all`,
  };
}

/** SA03: a script threw on the output side (the runner turned that instance / system off). */
export function scriptErrorEntry(e: ScriptErrorEvent): ConsoleEntry {
  // SB02: a project script's place (source line / col)
  const at = e.file ? ` at ${e.file}${e.line ? `:${e.line}` : ''}${e.col ? `:${e.col}` : ''}` : '';
  return {
    level: 'error',
    source: 'script',
    ...(e.file ? { file: e.file } : {}),
    message:
      e.kind === 'component'
        ? `${e.componentType} on ${e.entityName}: ${e.stage} threw: ${e.message}${at} (this component is off until Restart)`
        : `${e.module} system (${e.stage}, ${e.order}) threw: ${e.message}${at} (skipped until Restart)`,
  };
}

/** SC04: a warning of the script API (raised in the output window). */
export function scriptWarnEntry(e: ScriptWarnEvent): ConsoleEntry {
  return { level: 'warn', source: 'script', message: e.message };
}

/**
 * SB02: the Console lines of a `scripts.state` (only what changed since `prev`): each load
 * problem of a newly loaded generation (`scripts/a.ts:2:5 message`), and "changed: Restart to
 * apply" when a save during Play arrives.
 */
export function scriptsStateEntries(
  prev: ScriptsStateEvent | null,
  next: ScriptsStateEvent,
): ConsoleEntry[] {
  const out: ConsoleEntry[] = [];
  const loaded = !next.loading && next.generation !== (prev?.generation ?? 0);
  // a load that failed before a generation existed (main unreachable)
  const failed = !next.loading && prev?.loading === true && next.generation === prev.generation;
  if (loaded || failed)
    for (const d of next.diagnostics)
      out.push({
        level: 'error',
        source: 'script',
        ...(d.file ? { file: d.file } : {}),
        message: `${d.file}${d.line !== null ? `:${d.line}` : ''}${d.col !== null ? `:${d.col}` : ''} ${d.message}`,
      });
  // notes main sent once (the output keeps them in the state for an editor that links late)
  for (const message of next.notes ?? [])
    if (!prev?.notes?.includes(message)) out.push({ level: 'info', source: 'script', message });
  if (next.changed && !prev?.changed)
    out.push({
      level: 'info',
      source: 'script',
      message: 'scripts changed: Restart to apply (a save during Play changes nothing until then)',
    });
  return out;
}

export type ConsoleFeedDeps = {
  engine?: {
    on<
      T extends
        | 'function.diagnostics'
        | 'midi.state'
        | 'hud.tick'
        | 'script.error'
        | 'script.warn'
        | 'scripts.state',
    >(
      type: T,
      h: (e: EventOf<T>) => void,
    ): () => void;
  };
  capture?: { onStatus(cb: (s: CaptureStatus) => void): () => void };
  placement?: {
    get(): Promise<PlacementState>;
    onChange(cb: (s: PlacementState) => void): () => void;
  };
  /**
   * SB04: the latest `scripts.state` the page already has (the editor links to the output before
   * React mounts the feeds, so its first state arrives with nobody listening).
   */
  scriptsState?: () => ScriptsStateEvent | null;
  /** Label + current editor text of an editable function (for file:line), null when unknown. */
  functionInfo?: (id: string) => { label: string; text: string | null } | null;
  now?: () => number;
};

/** The state `startConsoleFeeds` last logged from the page's cache (see `ConsoleFeedDeps`). */
let seededScriptsState: ScriptsStateEvent | null = null;

/** Subscribes the feeds; returns the function that detaches them all. */
export function startConsoleFeeds(log: ConsoleLog, deps: ConsoleFeedDeps): () => void {
  const now = deps.now ?? Date.now;
  const add = (e: ConsoleEntry | null) => {
    if (e) appendConsoleLog(log, e, now());
  };
  const offs: (() => void)[] = [];
  const e = deps.engine;
  if (e) {
    const counts = new Map<string, number>();
    offs.push(
      e.on('function.diagnostics', ({ id, diagnostics }) => {
        const info = deps.functionInfo?.(id) ?? null;
        add(
          diagnosticsEntry(info?.label ?? id, diagnostics, counts.get(id) ?? 0, info?.text ?? null),
        );
        counts.set(id, diagnostics.length);
      }),
    );
    let midi: MidiStateEvent | null = null;
    offs.push(
      e.on('midi.state', (m) => {
        for (const x of midiEntries(midi, m)) add(x);
        midi = m;
      }),
    );
    offs.push(e.on('script.error', (x) => add(scriptErrorEntry(x))));
    offs.push(e.on('script.warn', (x) => add(scriptWarnEntry(x))));
    let scriptsState: ScriptsStateEvent | null = null;
    const early = deps.scriptsState?.() ?? null;
    if (early && early !== seededScriptsState) {
      seededScriptsState = early; // a remount of the feeds does not log it twice
      for (const entry of scriptsStateEntries(null, early)) add(entry);
      scriptsState = early;
    }
    offs.push(
      e.on('scripts.state', (x) => {
        for (const entry of scriptsStateEntries(scriptsState, x)) add(entry);
        scriptsState = x;
      }),
    );
    let panic: PanicMode = 'off';
    let lastGood: EngineHud['lastGood'] | null = null;
    let failure: string | null = null;
    const reseeds = createReseedWatch();
    offs.push(
      e.on('hud.tick', ({ engine, stage3 }) => {
        add(reseedEntry(reseeds, engine.reseeds ?? 0, stage3?.lanes ?? [], now()));
        add(panicEntry(panic, engine.host.panic));
        panic = engine.host.panic;
        add(lastGoodEntry(lastGood, engine.lastGood));
        lastGood = engine.lastGood;
        // GPU recovery / disabled passes (the last-good skip is logged above)
        const f = failureStatus(engine.host);
        if (f !== null && f !== failure)
          add({
            level: /failed|lost|disabled/.test(f) ? 'error' : 'warn',
            source: 'gpu',
            message: f,
          });
        failure = f;
      }),
    );
  }
  if (deps.capture) {
    let cap: CaptureStatus | null = null;
    offs.push(
      deps.capture.onStatus((s) => {
        add(captureEntry(cap, s));
        cap = s;
      }),
    );
  }
  if (deps.placement) {
    let place: PlacementState | null = null;
    // V02: the get() reply is dropped once a newer push arrived (header/use-placement.ts)
    offs.push(
      watchPlacement(deps.placement, (s) => {
        add(placementEntry(place, s));
        place = s;
      }),
    );
  }
  return () => {
    for (const off of offs.splice(0)) off();
  };
}
