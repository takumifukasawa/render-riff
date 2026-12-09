/**
 * SC04: warnings the script API raises while scripts load or run (render-riff/vfx `burst` no-ops,
 * RV01's reserved hooks). They run in the output window, so the host installs a sink that forwards
 * them to the editor's Console; the output's own `console.warn` stays. Each caller throttles
 * (once per target / type); this only delivers. Plain data + functions.
 */
export type ScriptWarnSink = (message: string) => void;

let sink: ScriptWarnSink | null = null;

/** The output window forwards warnings to the editor; null removes it. */
export function setScriptWarnSink(s: ScriptWarnSink | null): void {
  sink = s;
}

/** `console.warn` and, when a sink is installed, the editor's Console. Never throws. */
export function scriptWarn(message: string): void {
  (globalThis as { console?: { warn(m: string): void } }).console?.warn(message);
  try {
    sink?.(message);
  } catch {
    // a failing sink must not break the script that warned
  }
}
