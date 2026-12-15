/**
 * SC04: warnings the script API raises while scripts load or run (render-riff/vfx `burst` no-ops,
 * CA3's timeline event warnings). They run in the output window, so the host installs a sink that forwards
 * them to the editor's Console; the output's own `console.warn` stays. Each caller throttles
 * (once per target / type); this only delivers.
 *
 * RC01 (C5 / C-AZ-1 / C-AZ-2): a script chooses the text and the throttle keys of some warnings,
 * so delivery is bounded per run: at most `SCRIPT_WARN_LIMIT` messages (then one "suppressed"
 * line), each cut to `SCRIPT_WARN_MAX_LENGTH`. `resetScriptWarn` (Play / Restart) starts a new run:
 * the count and every once-per-run key (`scriptWarnOnce`) are forgotten. Plain data + functions.
 */
export type ScriptWarnSink = (message: string) => void;

/** Messages delivered per run before the rest are dropped. */
export const SCRIPT_WARN_LIMIT = 50;
/** A message longer than this is cut (with an ellipsis). */
export const SCRIPT_WARN_MAX_LENGTH = 300;

let sink: ScriptWarnSink | null = null;
let delivered = 0;
const onceKeys = new Set<string>();

/** The output window forwards warnings to the editor; null removes it. */
export function setScriptWarnSink(s: ScriptWarnSink | null): void {
  sink = s;
}

/** Play / Restart / reload: a new run (the delivery budget and the once-per-run keys are fresh). */
export function resetScriptWarn(): void {
  delivered = 0;
  onceKeys.clear();
}

function out(message: string): void {
  (globalThis as { console?: { warn(m: string): void } }).console?.warn(message);
  try {
    sink?.(message);
  } catch {
    // a failing sink must not break the script that warned
  }
}

/** `console.warn` and, when a sink is installed, the editor's Console. Never throws. */
export function scriptWarn(message: string): void {
  if (delivered > SCRIPT_WARN_LIMIT) return;
  if (delivered === SCRIPT_WARN_LIMIT) {
    delivered++;
    out(`script warnings: more than ${SCRIPT_WARN_LIMIT} in this run; the rest are not shown`);
    return;
  }
  delivered++;
  const text =
    message.length > SCRIPT_WARN_MAX_LENGTH
      ? `${message.slice(0, SCRIPT_WARN_MAX_LENGTH - 1)}…`
      : message;
  out(text);
}

/** One warning per `key` until `resetScriptWarn`. The keys kept are bounded too. */
export function scriptWarnOnce(key: string, message: string): void {
  if (onceKeys.has(key) || onceKeys.size >= SCRIPT_WARN_LIMIT) return;
  onceKeys.add(key.slice(0, SCRIPT_WARN_MAX_LENGTH));
  scriptWarn(message);
}
